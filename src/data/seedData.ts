import type {
  Calendar,
  CalendarSetMeta,
  ColorToken,
  ColorTokenStyle,
  DesignThemeOption,
  EventComment,
  FocusSession,
  NotificationSettings,
  ReminderLeadOption,
  ScheduleDataSnapshot,
  ScheduleEvent,
  ScheduleTask,
  SyncQueueItem,
  UserPreferences
} from '../types/schedule';

// ============================================================================
// Semantic Color Token Palette (8 Tokens — Light & Dark High-Contrast Safe)
// ============================================================================

export const COLOR_TOKEN_PALETTE: Record<ColorToken, ColorTokenStyle> = {
  sky: {
    token: 'sky',
    label: '晴空藍',
    hex: '#38BDF8',
    accentBarClass: 'bg-sky-500 dark:bg-sky-400',
    surfaceClass: 'bg-sky-50/90 dark:bg-sky-950/60 text-sky-950 dark:text-sky-100',
    borderClass: 'border-sky-300/80 dark:border-sky-500/40',
    badgeClass: 'bg-sky-100 text-sky-800 dark:bg-sky-900/70 dark:text-sky-200',
    dotClass: 'bg-sky-500'
  },
  emerald: {
    token: 'emerald',
    label: '森境綠',
    hex: '#10B981',
    accentBarClass: 'bg-emerald-500 dark:bg-emerald-400',
    surfaceClass: 'bg-emerald-50/90 dark:bg-emerald-950/60 text-emerald-950 dark:text-emerald-100',
    borderClass: 'border-emerald-300/80 dark:border-emerald-500/40',
    badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/70 dark:text-emerald-200',
    dotClass: 'bg-emerald-500'
  },
  amber: {
    token: 'amber',
    label: '暖陽琥珀',
    hex: '#F59E0B',
    accentBarClass: 'bg-amber-500 dark:bg-amber-400',
    surfaceClass: 'bg-amber-50/90 dark:bg-amber-950/60 text-amber-950 dark:text-amber-100',
    borderClass: 'border-amber-300/80 dark:border-amber-500/40',
    badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/70 dark:text-amber-200',
    dotClass: 'bg-amber-500'
  },
  violet: {
    token: 'violet',
    label: '星雲紫',
    hex: '#8B5CF6',
    accentBarClass: 'bg-violet-500 dark:bg-violet-400',
    surfaceClass: 'bg-violet-50/90 dark:bg-violet-950/60 text-violet-950 dark:text-violet-100',
    borderClass: 'border-violet-300/80 dark:border-violet-500/40',
    badgeClass: 'bg-violet-100 text-violet-800 dark:bg-violet-900/70 dark:text-violet-200',
    dotClass: 'bg-violet-500'
  },
  rose: {
    token: 'rose',
    label: '晨曦玫紅',
    hex: '#F43F5E',
    accentBarClass: 'bg-rose-500 dark:bg-rose-400',
    surfaceClass: 'bg-rose-50/90 dark:bg-rose-950/60 text-rose-950 dark:text-rose-100',
    borderClass: 'border-rose-300/80 dark:border-rose-500/40',
    badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/70 dark:text-rose-200',
    dotClass: 'bg-rose-500'
  },
  teal: {
    token: 'teal',
    label: '湖水青',
    hex: '#14B8A6',
    accentBarClass: 'bg-teal-500 dark:bg-teal-400',
    surfaceClass: 'bg-teal-50/90 dark:bg-teal-950/60 text-teal-950 dark:text-teal-100',
    borderClass: 'border-teal-300/80 dark:border-teal-500/40',
    badgeClass: 'bg-teal-100 text-teal-800 dark:bg-teal-900/70 dark:text-teal-200',
    dotClass: 'bg-teal-500'
  },
  orange: {
    token: 'orange',
    label: '夕陽橘',
    hex: '#F97316',
    accentBarClass: 'bg-orange-500 dark:bg-orange-400',
    surfaceClass: 'bg-orange-50/90 dark:bg-orange-950/60 text-orange-950 dark:text-orange-100',
    borderClass: 'border-orange-300/80 dark:border-orange-500/40',
    badgeClass: 'bg-orange-100 text-orange-800 dark:bg-orange-900/70 dark:text-orange-200',
    dotClass: 'bg-orange-500'
  },
  slate: {
    token: 'slate',
    label: '靜謐石板',
    hex: '#64748B',
    accentBarClass: 'bg-slate-500 dark:bg-slate-400',
    surfaceClass: 'bg-slate-100/90 dark:bg-slate-800/70 text-slate-900 dark:text-slate-100',
    borderClass: 'border-slate-300/80 dark:border-slate-600/50',
    badgeClass: 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-200',
    dotClass: 'bg-slate-500'
  }
};

export const COLOR_TOKEN_LIST: ColorTokenStyle[] = Object.values(COLOR_TOKEN_PALETTE);

// ============================================================================
// Calendar Sets & Design Theme Options Metadata
// ============================================================================

export const CALENDAR_SET_META: CalendarSetMeta[] = [
  { id: 'all', label: '全部行事曆', description: '檢視所有情境與團隊排程', icon: 'layers' },
  { id: 'personal', label: '個人生活', description: '運動、日常習慣與私人事務', icon: 'user' },
  { id: 'work', label: '工作專案', description: '專注開發、會議與交付里程碑', icon: 'briefcase' },
  { id: 'study', label: '學習成長', description: '閱讀筆記、課程與技能精進', icon: 'book-open' },
  { id: 'shared', label: '多人共享', description: '團隊協作日曆與即時行程留言', icon: 'users' }
];

export const DESIGN_THEME_OPTIONS: DesignThemeOption[] = [
  {
    id: 'sky-glass',
    name: '晴空',
    subtitle: '預設承襲咩創意工作室澄澈冰藍質感',
    icon: 'cloud',
    previewBg: '#F4F9FF',
    previewCard: 'rgba(255,255,255,0.84)',
    previewAccent: '#38BDF8'
  },
  {
    id: 'minimal-linear',
    name: '極簡',
    subtitle: '高資訊密度、俐落細線與低飽和專業色塊',
    icon: 'sliders-horizontal',
    previewBg: '#FFFFFF',
    previewCard: '#F8FAFC',
    previewAccent: '#2563EB'
  },
  {
    id: 'warm-journal',
    name: '溫暖',
    subtitle: '象牙紙感、圓潤膠囊與柔和琥珀光影',
    icon: 'book-open',
    previewBg: '#FAF6F0',
    previewCard: '#FFFDF9',
    previewAccent: '#D97706'
  }
];

// ============================================================================
// Legacy Seed Signatures Catalog (EXCLUSIVELY for one-time zero-loss cleanup)
// ============================================================================

export const LEGACY_INVITE_CODE = 'MEI248';
export const LEGACY_SHARED_NAME = '咩創協作團隊';
export const LEGACY_DEMO_MEMBER_IDS = ['demo-editor-lin', 'demo-viewer-chen'] as const;

export const LEGACY_SEED_CATALOG = {
  calendarIds: {
    work: '10000000-0000-4000-8000-000000000001',
    personal: '10000000-0000-4000-8000-000000000002',
    study: '10000000-0000-4000-8000-000000000003',
    shared: '10000000-0000-4000-8000-000000000004'
  },
  calendarDefaultNames: {
    '10000000-0000-4000-8000-000000000001': '產品與工作',
    '10000000-0000-4000-8000-000000000002': '個人生活',
    '10000000-0000-4000-8000-000000000003': '深度學習',
    '10000000-0000-4000-8000-000000000004': LEGACY_SHARED_NAME
  } as Record<string, string>,
  eventSignatures: {
    '20000000-0000-4000-8000-000000000001': {
      title: '每日站會與重點同步',
      notes: '快速同步今日三大目標與跨平台進度阻礙。',
      location: '咩創線上會議室',
      externalUid: 'mei-seed-standup@meischedule.app'
    },
    '20000000-0000-4000-8000-000000000002': {
      title: '介面原型設計與時間軸打磨',
      notes: '專注微調時間塊視覺層次與行動端響應式手感。',
      location: '工作室專注區',
      externalUid: 'mei-seed-deepwork@meischedule.app'
    },
    '20000000-0000-4000-8000-000000000003': {
      title: '咩創跨平台設計評審會',
      notes: '與設計與工程夥伴確認五端互動細節與發布排程。',
      location: '咩創線上會議室 A',
      externalUid: 'mei-seed-review@meischedule.app'
    },
    '20000000-0000-4000-8000-000000000004': {
      title: '系統架構閱讀與筆記整理',
      notes: '閱讀離線優先架構與 IndexedDB 雙向同步案例。',
      location: '書房',
      externalUid: 'mei-seed-study@meischedule.app'
    },
    '20000000-0000-4000-8000-000000000005': {
      title: '傍晚核心伸展與慢跑',
      notes: '維持體能節奏，每兩日進行 60 分鐘有氧與伸展。',
      location: '河濱步道',
      externalUid: 'mei-seed-workout@meischedule.app'
    },
    '20000000-0000-4000-8000-000000000006': {
      title: '咩時光版本發布準備日',
      notes: '全天檢視五端打包與大廳整合里程碑。',
      location: '',
      externalUid: 'mei-seed-allday@meischedule.app'
    },
    '20000000-0000-4000-8000-000000000007': {
      title: '客戶需求對齊與排程檢視',
      notes: '確認下一階段產品里程碑與回饋優先順序。',
      location: '台北信義共享會議室',
      externalUid: 'mei-seed-tomorrow@meischedule.app'
    }
  } as Record<string, { title: string; notes: string; location: string; externalUid: string }>,
  taskSignatures: {
    '30000000-0000-4000-8000-000000000001': {
      title: '整理跨五端發布檢核清單',
      notes: '核對 Web、macOS、Windows、iOS 與 Android 建置腳本。'
    },
    '30000000-0000-4000-8000-000000000002': {
      title: '回覆設計回饋並調整月總覽字距',
      notes: '確保窄屏手機月曆事件條仍能清楚閱讀標題。'
    },
    '30000000-0000-4000-8000-000000000003': {
      title: '完成日文聽力練習與單字複習',
      notes: '跟讀新聞音檔並整理核心文法筆記。'
    },
    '30000000-0000-4000-8000-000000000004': {
      title: '採買週末居家食材與咖啡豆',
      notes: '補齊燕麥奶、中淺焙手沖豆與新鮮蔬果。'
    }
  } as Record<string, { title: string; notes: string }>,
  commentIds: [
    '40000000-0000-4000-8000-000000000001',
    '40000000-0000-4000-8000-000000000002'
  ] as readonly string[],
  focusSignatures: {
    '50000000-0000-4000-8000-000000000001': {
      categoryTag: '工作',
      plannedMinutes: 25,
      actualMinutes: 25
    },
    '50000000-0000-4000-8000-000000000002': {
      categoryTag: '工作',
      plannedMinutes: 25,
      actualMinutes: 25
    },
    '50000000-0000-4000-8000-000000000003': {
      categoryTag: '學習',
      plannedMinutes: 50,
      actualMinutes: 50
    },
    '50000000-0000-4000-8000-000000000004': {
      categoryTag: '個人',
      plannedMinutes: 25,
      actualMinutes: 25
    }
  } as Record<string, { categoryTag: string; plannedMinutes: number; actualMinutes: number }>,
  demoMemberIds: LEGACY_DEMO_MEMBER_IDS,
  legacyInviteCode: LEGACY_INVITE_CODE,
  legacySharedName: LEGACY_SHARED_NAME
} as const;

export const DEFAULT_PERSONAL_CALENDAR_NAME = '我的行事曆';
export const DEFAULT_PERSONAL_CALENDAR_DESC = '個人日常與排程管理';

// ============================================================================
// Internal Random UUID v4 Helper (Zero circular dependency with sync service)
// ============================================================================

function createRandomUuidV4(): string {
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

// ============================================================================
// Local-Date Anchoring Helpers
// ============================================================================

function pad2(num: number): string {
  return String(num).padStart(2, '0');
}

export function formatLocalDate(baseDate: Date, dayOffset = 0): string {
  const target = new Date(
    baseDate.getFullYear(),
    baseDate.getMonth(),
    baseDate.getDate() + dayOffset
  );
  return `${target.getFullYear()}-${pad2(target.getMonth() + 1)}-${pad2(target.getDate())}`;
}

export function atLocalTime(
  baseDate: Date,
  dayOffset: number,
  hour: number,
  minute: number
): string {
  const target = new Date(
    baseDate.getFullYear(),
    baseDate.getMonth(),
    baseDate.getDate() + dayOffset,
    hour,
    minute,
    0,
    0
  );
  return target.toISOString();
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: true,
  systemPushEnabled: true,
  inAppBannerEnabled: true,
  soundEnabled: true,
  hapticEnabled: true,
  defaultReminderMinutes: [15],
  allDayReminderEnabled: true,
  allDayReminderTime: '09:00',
  taskDueReminderEnabled: true,
  taskDueReminderTime: '09:00',
  focusCompleteNotifyEnabled: true,
  quietHoursEnabled: false,
  quietHoursStart: '22:30',
  quietHoursEnd: '07:30'
};

export const REMINDER_LEAD_OPTIONS: ReminderLeadOption[] = [
  { minutes: 0, shortLabel: '準時', label: '準時提醒' },
  { minutes: 5, shortLabel: '5 分', label: '5 分鐘前' },
  { minutes: 10, shortLabel: '10 分', label: '10 分鐘前' },
  { minutes: 15, shortLabel: '15 分', label: '15 分鐘前' },
  { minutes: 30, shortLabel: '30 分', label: '30 分鐘前' },
  { minutes: 60, shortLabel: '1 小時', label: '1 小時前' },
  { minutes: 1440, shortLabel: '1 天', label: '1 天前' }
];

const HH_MM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

function sanitizeTimeHM(raw: unknown, fallback: string): string {
  return typeof raw === 'string' && HH_MM_PATTERN.test(raw.trim()) ? raw.trim() : fallback;
}

export function normalizeNotificationSettings(
  partial?: Partial<NotificationSettings> | null
): NotificationSettings {
  const defaultReminderMinutes = Array.isArray(partial?.defaultReminderMinutes)
    ? Array.from(
        new Set(
          partial.defaultReminderMinutes.filter(
            (v): v is number =>
              typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v) && v >= 0 && v <= 10080
          )
        )
      ).sort((a, b) => a - b)
    : [...DEFAULT_NOTIFICATION_SETTINGS.defaultReminderMinutes];

  return {
    enabled:
      typeof partial?.enabled === 'boolean'
        ? partial.enabled
        : DEFAULT_NOTIFICATION_SETTINGS.enabled,
    systemPushEnabled:
      typeof partial?.systemPushEnabled === 'boolean'
        ? partial.systemPushEnabled
        : DEFAULT_NOTIFICATION_SETTINGS.systemPushEnabled,
    inAppBannerEnabled:
      typeof partial?.inAppBannerEnabled === 'boolean'
        ? partial.inAppBannerEnabled
        : DEFAULT_NOTIFICATION_SETTINGS.inAppBannerEnabled,
    soundEnabled:
      typeof partial?.soundEnabled === 'boolean'
        ? partial.soundEnabled
        : DEFAULT_NOTIFICATION_SETTINGS.soundEnabled,
    hapticEnabled:
      typeof partial?.hapticEnabled === 'boolean'
        ? partial.hapticEnabled
        : DEFAULT_NOTIFICATION_SETTINGS.hapticEnabled,
    defaultReminderMinutes,
    allDayReminderEnabled:
      typeof partial?.allDayReminderEnabled === 'boolean'
        ? partial.allDayReminderEnabled
        : DEFAULT_NOTIFICATION_SETTINGS.allDayReminderEnabled,
    allDayReminderTime: sanitizeTimeHM(
      partial?.allDayReminderTime,
      DEFAULT_NOTIFICATION_SETTINGS.allDayReminderTime
    ),
    taskDueReminderEnabled:
      typeof partial?.taskDueReminderEnabled === 'boolean'
        ? partial.taskDueReminderEnabled
        : DEFAULT_NOTIFICATION_SETTINGS.taskDueReminderEnabled,
    taskDueReminderTime: sanitizeTimeHM(
      partial?.taskDueReminderTime,
      DEFAULT_NOTIFICATION_SETTINGS.taskDueReminderTime
    ),
    focusCompleteNotifyEnabled:
      typeof partial?.focusCompleteNotifyEnabled === 'boolean'
        ? partial.focusCompleteNotifyEnabled
        : DEFAULT_NOTIFICATION_SETTINGS.focusCompleteNotifyEnabled,
    quietHoursEnabled:
      typeof partial?.quietHoursEnabled === 'boolean'
        ? partial.quietHoursEnabled
        : DEFAULT_NOTIFICATION_SETTINGS.quietHoursEnabled,
    quietHoursStart: sanitizeTimeHM(
      partial?.quietHoursStart,
      DEFAULT_NOTIFICATION_SETTINGS.quietHoursStart
    ),
    quietHoursEnd: sanitizeTimeHM(
      partial?.quietHoursEnd,
      DEFAULT_NOTIFICATION_SETTINGS.quietHoursEnd
    )
  };
}

export function createDefaultPreferences(userId = 'local-guest'): UserPreferences {
  return {
    userId,
    designTheme: 'sky-glass',
    colorMode: 'system',
    workStartHour: 9,
    workEndHour: 18,
    defaultEventMinutes: 45,
    weekStartsOn: 1,
    activeCalendarSet: 'all',
    autoWrapTitles: true,
    notificationSettings: normalizeNotificationSettings(),
    updatedAt: new Date().toISOString()
  };
}

// ============================================================================
// Clean Zero-Sample Initial State Factory (1 Random-UUID Personal Calendar Only)
// ============================================================================

export function createCleanPersonalCalendar(
  ownerId = 'local-guest',
  displayName?: string,
  referenceDate: Date = new Date()
): Calendar {
  const nowIso = referenceDate.toISOString();
  const id = createRandomUuidV4();
  return {
    id,
    ownerId,
    name: DEFAULT_PERSONAL_CALENDAR_NAME,
    description: DEFAULT_PERSONAL_CALENDAR_DESC,
    colorToken: 'sky',
    icon: 'calendar',
    calendarSet: 'personal',
    isShared: false,
    inviteCode: null,
    inviteExpiresAt: null,
    visible: true,
    members: [
      {
        calendarId: id,
        userId: ownerId,
        displayName: displayName?.trim() || '我',
        role: 'owner',
        joinedAt: nowIso
      }
    ],
    createdAt: nowIso,
    updatedAt: nowIso
  };
}

/**
 * Generates a completely clean initial state:
 * - Exactly 1 personal calendar ("我的行事曆") with a fresh random UUID v4
 * - 0 shared groups, 0 events, 0 tasks, 0 comments, 0 focus sessions
 */
export function createCleanInitialScheduleState(
  ownerId = 'local-guest',
  displayName?: string,
  referenceDate: Date = new Date()
): { snapshot: ScheduleDataSnapshot; preferences: UserPreferences } {
  const personalCal = createCleanPersonalCalendar(ownerId, displayName, referenceDate);
  return {
    snapshot: {
      calendars: [personalCal],
      events: [],
      tasks: [],
      comments: [],
      focusSessions: []
    },
    preferences: createDefaultPreferences(ownerId)
  };
}

/**
 * Legacy entry-point retained for compatibility; strictly delegates to clean zero-sample state.
 */
export function createSeedScheduleData(
  referenceDate: Date = new Date(),
  ownerId = 'local-guest',
  displayName?: string
): { snapshot: ScheduleDataSnapshot; preferences: UserPreferences } {
  return createCleanInitialScheduleState(ownerId, displayName, referenceDate);
}

/**
 * Detects an untouched default guest snapshot (zero user data and at most the single unmodified
 * default "我的行事曆") so signing into an existing cloud account never creates duplicate calendars.
 */
export function isEmptyDefaultGuestSnapshot(snapshot: ScheduleDataSnapshot): boolean {
  if (
    snapshot.events.length > 0 ||
    snapshot.tasks.length > 0 ||
    snapshot.comments.length > 0 ||
    snapshot.focusSessions.length > 0
  ) {
    return false;
  }
  if (snapshot.calendars.length === 0) return true;
  if (snapshot.calendars.length > 1) return false;
  const only = snapshot.calendars[0];
  return (
    !only.isShared &&
    only.name === DEFAULT_PERSONAL_CALENDAR_NAME &&
    only.description === DEFAULT_PERSONAL_CALENDAR_DESC &&
    only.colorToken === 'sky' &&
    only.calendarSet === 'personal' &&
    only.updatedAt === only.createdAt
  );
}

// ============================================================================
// One-Time Zero-Data-Loss Legacy Seed & MEI248 Cleanup Algorithm
// ============================================================================

export interface LegacyCleanupResult {
  snapshot: ScheduleDataSnapshot;
  preferences: UserPreferences | null;
  syncQueue: SyncQueueItem[];
  changed: boolean;
}

const LEGACY_COMMENT_ID_SET = new Set<string>(LEGACY_SEED_CATALOG.commentIds);
const LEGACY_DEMO_MEMBER_SET = new Set<string>(LEGACY_SEED_CATALOG.demoMemberIds);
const LEGACY_PERSONAL_CAL_IDS = new Set<string>([
  LEGACY_SEED_CATALOG.calendarIds.work,
  LEGACY_SEED_CATALOG.calendarIds.personal,
  LEGACY_SEED_CATALOG.calendarIds.study
]);

export function cleanupLegacySeedSnapshot(
  snapshot: ScheduleDataSnapshot,
  preferences: UserPreferences | null,
  syncQueue: SyncQueueItem[],
  ownerId = 'local-guest',
  displayName?: string
): LegacyCleanupResult {
  let changed = false;
  const removedIds = new Set<string>();
  const preservedIdRemap = new Map<string, string>();

  // 1. Identify events that have user-authored comments (must NEVER be removed as untouched)
  const userAuthoredCommentEventIds = new Set<string>();
  for (const cmt of snapshot.comments) {
    if (!LEGACY_COMMENT_ID_SET.has(cmt.id) && !LEGACY_DEMO_MEMBER_SET.has(cmt.authorId)) {
      userAuthoredCommentEventIds.add(cmt.eventId);
    }
  }

  // 2. Filter & remap events (remove untouched legacy seeds; preserve & rekey modified/user events)
  const keptEvents: ScheduleEvent[] = [];
  for (const evt of snapshot.events) {
    const sig = LEGACY_SEED_CATALOG.eventSignatures[evt.id];
    if (sig) {
      const isUntouched =
        evt.title === sig.title &&
        evt.notes === sig.notes &&
        evt.location === sig.location &&
        evt.status === 'scheduled' &&
        evt.updatedAt === evt.createdAt &&
        !userAuthoredCommentEventIds.has(evt.id);

      if (isUntouched) {
        removedIds.add(evt.id);
        changed = true;
        continue;
      }

      const freshId = createRandomUuidV4();
      preservedIdRemap.set(evt.id, freshId);
      changed = true;
      keptEvents.push({
        ...evt,
        id: freshId,
        externalUid:
          evt.externalUid && evt.externalUid.startsWith('mei-seed-')
            ? `mei-${freshId}@meischedule.app`
            : evt.externalUid
      });
    } else {
      keptEvents.push(evt);
    }
  }

  const keptEventIds = new Set(keptEvents.map((e) => e.id));

  // 3. Filter & remap tasks
  const keptTasks: ScheduleTask[] = [];
  for (const task of snapshot.tasks) {
    const sig = LEGACY_SEED_CATALOG.taskSignatures[task.id];
    let taskId = task.id;
    if (sig) {
      const isUntouched =
        task.title === sig.title &&
        task.notes === sig.notes &&
        task.completed === false &&
        task.scheduledEventId === null &&
        task.updatedAt === task.createdAt;

      if (isUntouched) {
        removedIds.add(task.id);
        changed = true;
        continue;
      }

      taskId = createRandomUuidV4();
      preservedIdRemap.set(task.id, taskId);
      changed = true;
    }

    let nextScheduledEventId = task.scheduledEventId ?? null;
    if (nextScheduledEventId) {
      if (removedIds.has(nextScheduledEventId)) {
        nextScheduledEventId = null;
        changed = true;
      } else if (preservedIdRemap.has(nextScheduledEventId)) {
        nextScheduledEventId = preservedIdRemap.get(nextScheduledEventId)!;
        changed = true;
      } else if (!keptEventIds.has(nextScheduledEventId)) {
        nextScheduledEventId = null;
        changed = true;
      }
    }

    keptTasks.push({
      ...task,
      id: taskId,
      scheduledEventId: nextScheduledEventId
    });
  }

  const keptTaskIds = new Set(keptTasks.map((t) => t.id));

  // 4. Filter & remap comments
  const keptComments: EventComment[] = [];
  for (const cmt of snapshot.comments) {
    if (LEGACY_COMMENT_ID_SET.has(cmt.id) || LEGACY_DEMO_MEMBER_SET.has(cmt.authorId)) {
      removedIds.add(cmt.id);
      changed = true;
      continue;
    }
    const resolvedEventId = preservedIdRemap.get(cmt.eventId) ?? cmt.eventId;
    if (!keptEventIds.has(resolvedEventId)) {
      removedIds.add(cmt.id);
      changed = true;
      continue;
    }
    if (resolvedEventId !== cmt.eventId) {
      changed = true;
    }
    keptComments.push({
      ...cmt,
      eventId: resolvedEventId
    });
  }

  // 5. Filter & remap focus sessions
  const keptFocusSessions: FocusSession[] = [];
  for (const sess of snapshot.focusSessions) {
    const sig = LEGACY_SEED_CATALOG.focusSignatures[sess.id];
    if (
      sig &&
      sess.categoryTag === sig.categoryTag &&
      sess.plannedMinutes === sig.plannedMinutes &&
      sess.actualMinutes === sig.actualMinutes
    ) {
      removedIds.add(sess.id);
      changed = true;
      continue;
    }

    let sessId = sess.id;
    if (sig) {
      sessId = createRandomUuidV4();
      preservedIdRemap.set(sess.id, sessId);
      changed = true;
    }

    let nextEventId = sess.eventId ?? null;
    if (nextEventId) {
      if (removedIds.has(nextEventId)) {
        nextEventId = null;
        changed = true;
      } else if (preservedIdRemap.has(nextEventId)) {
        nextEventId = preservedIdRemap.get(nextEventId)!;
        changed = true;
      } else if (!keptEventIds.has(nextEventId)) {
        nextEventId = null;
        changed = true;
      }
    }

    let nextTaskId = sess.taskId ?? null;
    if (nextTaskId) {
      if (removedIds.has(nextTaskId)) {
        nextTaskId = null;
        changed = true;
      } else if (preservedIdRemap.has(nextTaskId)) {
        nextTaskId = preservedIdRemap.get(nextTaskId)!;
        changed = true;
      } else if (!keptTaskIds.has(nextTaskId)) {
        nextTaskId = null;
        changed = true;
      }
    }

    keptFocusSessions.push({
      ...sess,
      id: sessId,
      eventId: nextEventId,
      taskId: nextTaskId
    });
  }

  // 6. Clean legacy fixed calendars & MEI248 shared group while migrating real items safely
  const itemCountByCal = new Map<string, number>();
  for (const evt of keptEvents) {
    itemCountByCal.set(evt.calendarId, (itemCountByCal.get(evt.calendarId) || 0) + 1);
  }
  for (const task of keptTasks) {
    if (task.calendarId) {
      itemCountByCal.set(task.calendarId, (itemCountByCal.get(task.calendarId) || 0) + 1);
    }
  }

  const calIdRedirect = new Map<string, string>();
  const needsPersonalMigrationCalIds = new Set<string>();
  const removedCalIds = new Set<string>();
  const keptCalendars: Calendar[] = [];

  for (const cal of snapshot.calendars) {
    const originalMembers = cal.members || [];
    const cleanedMembers = originalMembers.filter((m) => !LEGACY_DEMO_MEMBER_SET.has(m.userId));
    if (cleanedMembers.length !== originalMembers.length) {
      changed = true;
    }

    const nonDemoNonOwnerMembers = cleanedMembers.filter((m) => m.userId !== cal.ownerId);
    const isLegacyShared =
      cal.id === LEGACY_SEED_CATALOG.calendarIds.shared ||
      (cal.isShared &&
        cal.inviteCode?.toUpperCase() === LEGACY_INVITE_CODE &&
        nonDemoNonOwnerMembers.length === 0);

    if (isLegacyShared) {
      removedCalIds.add(cal.id);
      removedIds.add(cal.id);
      changed = true;
      if ((itemCountByCal.get(cal.id) || 0) > 0) {
        needsPersonalMigrationCalIds.add(cal.id);
      }
      continue;
    }

    if (LEGACY_PERSONAL_CAL_IDS.has(cal.id)) {
      const defaultName = LEGACY_SEED_CATALOG.calendarDefaultNames[cal.id];
      const hasRealItems = (itemCountByCal.get(cal.id) || 0) > 0;
      const isUntouchedCal = cal.name === defaultName && cal.updatedAt === cal.createdAt;

      if (isUntouchedCal) {
        removedCalIds.add(cal.id);
        removedIds.add(cal.id);
        changed = true;
        if (hasRealItems) {
          needsPersonalMigrationCalIds.add(cal.id);
        }
        continue;
      }

      // User actively renamed or edited this legacy personal calendar -> preserve under fresh random UUID
      const freshCalId = createRandomUuidV4();
      calIdRedirect.set(cal.id, freshCalId);
      changed = true;
      keptCalendars.push({
        ...cal,
        id: freshCalId,
        members: cleanedMembers.map((m) => ({ ...m, calendarId: freshCalId }))
      });
      continue;
    }

    keptCalendars.push({
      ...cal,
      members: cal.members ? cleanedMembers : cal.members
    });
  }

  // Ensure at least 1 clean non-shared personal calendar exists
  let targetPersonalCal =
    keptCalendars.find((c) => !c.isShared && c.ownerId === ownerId) ||
    keptCalendars.find((c) => !c.isShared);

  if (!targetPersonalCal) {
    targetPersonalCal = createCleanPersonalCalendar(ownerId, displayName);
    keptCalendars.unshift(targetPersonalCal);
    changed = true;
  }

  for (const oldCalId of needsPersonalMigrationCalIds) {
    calIdRedirect.set(oldCalId, targetPersonalCal.id);
  }

  const keptCalendarIdSet = new Set(keptCalendars.map((c) => c.id));

  const finalEvents = keptEvents.map((evt) => {
    const mappedCalId = calIdRedirect.get(evt.calendarId);
    if (mappedCalId) {
      changed = true;
      return { ...evt, calendarId: mappedCalId };
    }
    if (!keptCalendarIdSet.has(evt.calendarId)) {
      changed = true;
      return { ...evt, calendarId: targetPersonalCal!.id };
    }
    return evt;
  });

  const finalTasks = keptTasks.map((task) => {
    if (!task.calendarId) return task;
    const mappedCalId = calIdRedirect.get(task.calendarId);
    if (mappedCalId) {
      changed = true;
      return { ...task, calendarId: mappedCalId };
    }
    if (!keptCalendarIdSet.has(task.calendarId)) {
      changed = true;
      return { ...task, calendarId: targetPersonalCal!.id };
    }
    return task;
  });

  // 7. Prune obsolete syncQueue operations targeting removed legacy records or demo members
  const finalSyncQueue = syncQueue.filter((item) => {
    if (removedIds.has(item.recordId) || removedCalIds.has(item.recordId)) {
      changed = true;
      return false;
    }
    if (item.entity === 'calendar_members') {
      const [calPart, userPart] = item.recordId.split('::');
      if (removedCalIds.has(calPart) || LEGACY_DEMO_MEMBER_SET.has(userPart || '')) {
        changed = true;
        return false;
      }
    }
    return true;
  });

  // 8. Reset orphaned activeCalendarSet to 'all' so migrated real items remain visible
  let finalPreferences = preferences;
  if (finalPreferences && finalPreferences.activeCalendarSet !== 'all') {
    const hasMatchingSet = keptCalendars.some(
      (c) => c.calendarSet === finalPreferences!.activeCalendarSet
    );
    if (!hasMatchingSet) {
      finalPreferences = {
        ...finalPreferences,
        activeCalendarSet: 'all',
        updatedAt: new Date().toISOString()
      };
      changed = true;
    }
  }

  return {
    snapshot: {
      calendars: keptCalendars,
      events: finalEvents,
      tasks: finalTasks,
      comments: keptComments,
      focusSessions: keptFocusSessions
    },
    preferences: finalPreferences,
    syncQueue: finalSyncQueue,
    changed
  };
}
