import type {
  Calendar,
  EventComment,
  FocusSession,
  ScheduleDataSnapshot,
  ScheduleEvent,
  ScheduleTask,
  SyncQueueItem,
  UserPreferences
} from '../types/schedule';

// ============================================================================
// Local-First Persistence Engine — IndexedDB -> localStorage -> In-Memory Map
// Epoch-isolated & per-epoch serialized to prevent stale async writes from
// clobbering newer user edits or subsequent test IDBFactory instances.
// ============================================================================

export const SCHEDULE_DB_NAME = 'mei_schedule_db_v1';
export const SCHEDULE_DB_VERSION = 1;
export const SCHEDULE_FALLBACK_STORAGE_KEY = 'mei_schedule_local_fallback_v1';
export const SCHEDULE_LOCAL_BROADCAST_CHANNEL = 'mei_schedule_local_sync_v1';

export type StorageBackendKind = 'indexeddb' | 'localstorage' | 'memory';

export interface LocalHydrationResult {
  snapshot: ScheduleDataSnapshot;
  preferences: UserPreferences | null;
  syncQueue: SyncQueueItem[];
  lastSyncedAt: string | null;
  seeded: boolean;
  backend: StorageBackendKind;
}

export interface LoadInitialStateOptions {
  signal?: AbortSignal;
}

interface LocalFallbackEnvelope {
  seededV1: boolean;
  lastSyncedAt: string | null;
  calendars: Calendar[];
  events: ScheduleEvent[];
  tasks: ScheduleTask[];
  comments: EventComment[];
  focusSessions: FocusSession[];
  preferences: UserPreferences | null;
  syncQueue: SyncQueueItem[];
}

type OpenDbOutcome =
  | { status: 'ready'; db: IDBDatabase }
  | { status: 'fallback' }
  | { status: 'stale' };

const SNAPSHOT_STORES = ['calendars', 'events', 'tasks', 'comments', 'focusSessions'] as const;
const ALL_IDB_STORES = [
  'calendars',
  'events',
  'tasks',
  'comments',
  'focusSessions',
  'preferences',
  'syncQueue',
  'meta'
] as const;
const TAB_SENDER_ID = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

let storageEpoch = 0;
let activeIdbFactory: IDBFactory | null = null;
let activeDbInstance: IDBDatabase | null = null;
let cachedDbPromise: Promise<IDBDatabase> | null = null;
let activeBackend: StorageBackendKind = 'indexeddb';
let opQueue: Promise<void> = Promise.resolve();
const memoryStore = new Map<string, string>();
const pendingBroadcastHandles = new Set<{
  timer: ReturnType<typeof setTimeout>;
  channel: BroadcastChannel;
}>();

function isStaleEpoch(epoch: number): boolean {
  return epoch !== storageEpoch;
}

function createEmptyEnvelope(): LocalFallbackEnvelope {
  return {
    seededV1: false,
    lastSyncedAt: null,
    calendars: [],
    events: [],
    tasks: [],
    comments: [],
    focusSessions: [],
    preferences: null,
    syncQueue: []
  };
}

function createEmptyHydrationResult(): LocalHydrationResult {
  return {
    snapshot: {
      calendars: [],
      events: [],
      tasks: [],
      comments: [],
      focusSessions: []
    },
    preferences: null,
    syncQueue: [],
    lastSyncedAt: null,
    seeded: false,
    backend: activeBackend
  };
}

function runSerialized<T>(
  epoch: number,
  fn: () => Promise<T>,
  staleFallback: () => T
): Promise<T> {
  if (isStaleEpoch(epoch)) {
    return Promise.resolve(staleFallback());
  }

  const task = opQueue.then(async () => {
    if (isStaleEpoch(epoch)) {
      return staleFallback();
    }
    return fn();
  });

  const settled = task.then(
    () => undefined,
    () => undefined
  );
  if (!isStaleEpoch(epoch)) {
    opQueue = settled;
  }
  return task;
}

function getSafeLocalStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    const ls = window.localStorage;
    if (!ls || typeof ls.getItem !== 'function' || typeof ls.setItem !== 'function') {
      return null;
    }
    const probeKey = '__mei_schedule_ls_probe__';
    ls.setItem(probeKey, '1');
    ls.removeItem(probeKey);
    return ls;
  } catch {
    return null;
  }
}

function readFallbackEnvelope(epoch: number): LocalFallbackEnvelope {
  if (isStaleEpoch(epoch)) {
    return createEmptyEnvelope();
  }
  const ls = getSafeLocalStorage();
  if (ls) {
    activeBackend = 'localstorage';
    try {
      const raw = ls.getItem(SCHEDULE_FALLBACK_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LocalFallbackEnvelope>;
        return { ...createEmptyEnvelope(), ...parsed };
      }
      return createEmptyEnvelope();
    } catch {
      return createEmptyEnvelope();
    }
  }

  activeBackend = 'memory';
  try {
    const raw = memoryStore.get(SCHEDULE_FALLBACK_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalFallbackEnvelope>;
      return { ...createEmptyEnvelope(), ...parsed };
    }
  } catch {
    // Ignore parse errors
  }
  return createEmptyEnvelope();
}

function writeFallbackEnvelope(envelope: LocalFallbackEnvelope, epoch: number): void {
  if (isStaleEpoch(epoch)) return;
  const serialized = JSON.stringify(envelope);
  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      ls.setItem(SCHEDULE_FALLBACK_STORAGE_KEY, serialized);
      activeBackend = 'localstorage';
      return;
    } catch {
      // QuotaExceededError or SecurityError -> degrade to memory
    }
  }
  if (isStaleEpoch(epoch)) return;
  memoryStore.set(SCHEDULE_FALLBACK_STORAGE_KEY, serialized);
  activeBackend = 'memory';
}

function getCurrentIdbFactory(): IDBFactory | null {
  try {
    const factory = typeof globalThis !== 'undefined' ? globalThis.indexedDB : undefined;
    return factory && typeof factory.open === 'function' ? factory : null;
  } catch {
    return null;
  }
}

function safeCloseDb(db: IDBDatabase | null): void {
  if (!db) return;
  try {
    db.close();
  } catch {
    // Ignore close errors on already-closed IDB instances
  }
}

async function openDatabase(expectedEpoch: number): Promise<OpenDbOutcome> {
  if (isStaleEpoch(expectedEpoch)) {
    return { status: 'stale' };
  }

  const currentFactory = getCurrentIdbFactory();
  if (!currentFactory) {
    cachedDbPromise = null;
    activeIdbFactory = null;
    safeCloseDb(activeDbInstance);
    activeDbInstance = null;
    activeBackend = getSafeLocalStorage() ? 'localstorage' : 'memory';
    return { status: 'fallback' };
  }

  // Handle Vitest fake-indexeddb factory replacement cleanly across tests
  if (currentFactory !== activeIdbFactory) {
    safeCloseDb(activeDbInstance);
    activeDbInstance = null;
    cachedDbPromise = null;
    activeIdbFactory = currentFactory;
  }

  if (cachedDbPromise) {
    const existingPromise = cachedDbPromise;
    try {
      const db = await existingPromise;
      if (isStaleEpoch(expectedEpoch)) {
        safeCloseDb(db);
        return { status: 'stale' };
      }
      activeDbInstance = db;
      activeBackend = 'indexeddb';
      return { status: 'ready', db };
    } catch {
      if (isStaleEpoch(expectedEpoch)) {
        return { status: 'stale' };
      }
      if (cachedDbPromise === existingPromise) {
        cachedDbPromise = null;
      }
    }
  }

  if (isStaleEpoch(expectedEpoch)) {
    return { status: 'stale' };
  }

  const openPromise = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const request = currentFactory.open(SCHEDULE_DB_NAME, SCHEDULE_DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('calendars')) {
          db.createObjectStore('calendars', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('events')) {
          const store = db.createObjectStore('events', { keyPath: 'id' });
          store.createIndex('by_calendar', 'calendarId', { unique: false });
          store.createIndex('by_start', 'startAt', { unique: false });
          store.createIndex('by_external_uid', 'externalUid', { unique: false });
        }
        if (!db.objectStoreNames.contains('tasks')) {
          const store = db.createObjectStore('tasks', { keyPath: 'id' });
          store.createIndex('by_completed', 'completed', { unique: false });
          store.createIndex('by_sort', 'sortOrder', { unique: false });
        }
        if (!db.objectStoreNames.contains('comments')) {
          const store = db.createObjectStore('comments', { keyPath: 'id' });
          store.createIndex('by_event', 'eventId', { unique: false });
        }
        if (!db.objectStoreNames.contains('focusSessions')) {
          const store = db.createObjectStore('focusSessions', { keyPath: 'id' });
          store.createIndex('by_started', 'startedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('preferences')) {
          db.createObjectStore('preferences', { keyPath: 'userId' });
        }
        if (!db.objectStoreNames.contains('syncQueue')) {
          const store = db.createObjectStore('syncQueue', { keyPath: 'id' });
          store.createIndex('by_queued', 'queuedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        if (isStaleEpoch(expectedEpoch)) {
          safeCloseDb(db);
          reject(new Error('Stale storage epoch'));
          return;
        }
        activeDbInstance = db;
        activeBackend = 'indexeddb';
        resolve(db);
      };

      request.onerror = () => {
        reject(request.error || new Error('IndexedDB open failed'));
      };
    } catch (err) {
      reject(err);
    }
  });

  cachedDbPromise = openPromise;

  try {
    const db = await openPromise;
    if (isStaleEpoch(expectedEpoch)) {
      safeCloseDb(db);
      return { status: 'stale' };
    }
    return { status: 'ready', db };
  } catch {
    if (isStaleEpoch(expectedEpoch)) {
      return { status: 'stale' };
    }
    if (cachedDbPromise === openPromise) {
      cachedDbPromise = null;
    }
    activeBackend = getSafeLocalStorage() ? 'localstorage' : 'memory';
    return { status: 'fallback' };
  }
}

function idbGetAll<T>(store: IDBObjectStore): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const req = store.getAll();
    req.onsuccess = () => resolve((req.result || []) as T[]);
    req.onerror = () => reject(req.error);
  });
}

function idbGet<T>(store: IDBObjectStore, key: IDBValidKey): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

function awaitTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

function broadcastLocalStateChanged(epoch: number): void {
  if (isStaleEpoch(epoch)) return;
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(SCHEDULE_LOCAL_BROADCAST_CHANNEL);
    channel.postMessage({
      type: 'LOCAL_STATE_UPDATED',
      senderId: TAB_SENDER_ID,
      timestamp: Date.now()
    });
    const handle = {
      channel,
      timer: setTimeout(() => {
        pendingBroadcastHandles.delete(handle);
        try {
          channel.close();
        } catch {
          // Ignore close errors
        }
      }, 50)
    };
    pendingBroadcastHandles.add(handle);
  } catch {
    // Ignore BroadcastChannel restrictions
  }
}

export function getStorageBackend(): StorageBackendKind {
  return activeBackend;
}

export function resetLocalStoreCacheForTests(): void {
  // Bump epoch first so all in-flight operations from the previous test/session abort cleanly
  storageEpoch += 1;

  const prevPromise = cachedDbPromise;
  const prevDb = activeDbInstance;

  cachedDbPromise = null;
  activeIdbFactory = null;
  activeDbInstance = null;
  opQueue = Promise.resolve();
  memoryStore.clear();

  safeCloseDb(prevDb);
  if (prevPromise) {
    void prevPromise
      .then((db) => {
        safeCloseDb(db);
      })
      .catch(() => {});
  }

  for (const handle of pendingBroadcastHandles) {
    clearTimeout(handle.timer);
    try {
      handle.channel.close();
    } catch {
      // Ignore close errors
    }
  }
  pendingBroadcastHandles.clear();
}

// ============================================================================
// Internal Unqueued Primitives (Epoch-Guarded, Safe to Compose Inside opQueue)
// ============================================================================

async function loadFullLocalStateInternal(epoch: number): Promise<LocalHydrationResult | null> {
  if (isStaleEpoch(epoch)) return null;

  const outcome = await openDatabase(epoch);
  if (outcome.status === 'stale' || isStaleEpoch(epoch)) {
    return null;
  }

  if (outcome.status === 'fallback') {
    const env = readFallbackEnvelope(epoch);
    if (isStaleEpoch(epoch)) return null;
    return {
      snapshot: {
        calendars: env.calendars,
        events: env.events,
        tasks: env.tasks,
        comments: env.comments,
        focusSessions: env.focusSessions
      },
      preferences: env.preferences,
      syncQueue: env.syncQueue,
      lastSyncedAt: env.lastSyncedAt,
      seeded: env.seededV1,
      backend: activeBackend
    };
  }

  const db = outcome.db;
  try {
    const tx = db.transaction([...ALL_IDB_STORES], 'readonly');
    const [calendars, events, tasks, comments, focusSessions, prefsList, syncQueue, seededMeta, lastSyncMeta] =
      await Promise.all([
        idbGetAll<Calendar>(tx.objectStore('calendars')),
        idbGetAll<ScheduleEvent>(tx.objectStore('events')),
        idbGetAll<ScheduleTask>(tx.objectStore('tasks')),
        idbGetAll<EventComment>(tx.objectStore('comments')),
        idbGetAll<FocusSession>(tx.objectStore('focusSessions')),
        idbGetAll<UserPreferences>(tx.objectStore('preferences')),
        idbGetAll<SyncQueueItem>(tx.objectStore('syncQueue')),
        idbGet<{ key: string; value: boolean }>(tx.objectStore('meta'), 'seeded_v1'),
        idbGet<{ key: string; value: string | null }>(tx.objectStore('meta'), 'last_synced_at')
      ]);

    if (isStaleEpoch(epoch)) return null;

    const sortedPrefs = prefsList.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));

    return {
      snapshot: {
        calendars,
        events,
        tasks: tasks.sort((a, b) => a.sortOrder - b.sortOrder),
        comments: comments.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
        focusSessions
      },
      preferences: sortedPrefs[0] || null,
      syncQueue: syncQueue.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt)),
      lastSyncedAt: lastSyncMeta?.value ?? null,
      seeded: Boolean(seededMeta?.value),
      backend: 'indexeddb'
    };
  } catch {
    if (isStaleEpoch(epoch)) return null;
    const env = readFallbackEnvelope(epoch);
    if (isStaleEpoch(epoch)) return null;
    return {
      snapshot: {
        calendars: env.calendars,
        events: env.events,
        tasks: env.tasks,
        comments: env.comments,
        focusSessions: env.focusSessions
      },
      preferences: env.preferences,
      syncQueue: env.syncQueue,
      lastSyncedAt: env.lastSyncedAt,
      seeded: env.seededV1,
      backend: activeBackend
    };
  }
}

async function setMetaFlagInternal(key: string, value: unknown, epoch: number): Promise<void> {
  if (isStaleEpoch(epoch)) return;
  const outcome = await openDatabase(epoch);
  if (outcome.status === 'stale' || isStaleEpoch(epoch)) return;

  if (outcome.status === 'fallback') {
    const env = readFallbackEnvelope(epoch);
    if (isStaleEpoch(epoch)) return;
    if (key === 'seeded_v1') env.seededV1 = Boolean(value);
    if (key === 'last_synced_at') env.lastSyncedAt = (value as string | null) ?? null;
    writeFallbackEnvelope(env, epoch);
    return;
  }

  try {
    const tx = outcome.db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ key, value });
    await awaitTx(tx);
  } catch {
    if (isStaleEpoch(epoch)) return;
    const env = readFallbackEnvelope(epoch);
    if (isStaleEpoch(epoch)) return;
    if (key === 'seeded_v1') env.seededV1 = Boolean(value);
    if (key === 'last_synced_at') env.lastSyncedAt = (value as string | null) ?? null;
    writeFallbackEnvelope(env, epoch);
  }
}

async function saveSnapshotInternal(
  snapshot: ScheduleDataSnapshot,
  options: { broadcast?: boolean },
  epoch: number
): Promise<void> {
  if (isStaleEpoch(epoch)) return;
  const outcome = await openDatabase(epoch);
  if (outcome.status === 'stale' || isStaleEpoch(epoch)) return;

  if (outcome.status === 'fallback') {
    const env = readFallbackEnvelope(epoch);
    if (isStaleEpoch(epoch)) return;
    env.calendars = snapshot.calendars;
    env.events = snapshot.events;
    env.tasks = snapshot.tasks;
    env.comments = snapshot.comments;
    env.focusSessions = snapshot.focusSessions;
    writeFallbackEnvelope(env, epoch);
    if (options.broadcast !== false) broadcastLocalStateChanged(epoch);
    return;
  }

  try {
    const tx = outcome.db.transaction([...SNAPSHOT_STORES], 'readwrite');
    for (const storeName of SNAPSHOT_STORES) {
      const store = tx.objectStore(storeName);
      store.clear();
      const items = snapshot[storeName];
      for (const item of items) {
        store.put(item);
      }
    }
    await awaitTx(tx);
  } catch {
    if (isStaleEpoch(epoch)) return;
    const env = readFallbackEnvelope(epoch);
    if (isStaleEpoch(epoch)) return;
    env.calendars = snapshot.calendars;
    env.events = snapshot.events;
    env.tasks = snapshot.tasks;
    env.comments = snapshot.comments;
    env.focusSessions = snapshot.focusSessions;
    writeFallbackEnvelope(env, epoch);
  }

  if (!isStaleEpoch(epoch) && options.broadcast !== false) {
    broadcastLocalStateChanged(epoch);
  }
}

async function savePreferencesInternal(
  preferences: UserPreferences,
  options: { broadcast?: boolean },
  epoch: number
): Promise<void> {
  if (isStaleEpoch(epoch)) return;
  const outcome = await openDatabase(epoch);
  if (outcome.status === 'stale' || isStaleEpoch(epoch)) return;

  if (outcome.status === 'fallback') {
    const env = readFallbackEnvelope(epoch);
    if (isStaleEpoch(epoch)) return;
    env.preferences = preferences;
    writeFallbackEnvelope(env, epoch);
    if (options.broadcast !== false) broadcastLocalStateChanged(epoch);
    return;
  }

  try {
    const tx = outcome.db.transaction('preferences', 'readwrite');
    const store = tx.objectStore('preferences');
    store.clear();
    store.put(preferences);
    await awaitTx(tx);
  } catch {
    if (isStaleEpoch(epoch)) return;
    const env = readFallbackEnvelope(epoch);
    if (isStaleEpoch(epoch)) return;
    env.preferences = preferences;
    writeFallbackEnvelope(env, epoch);
  }

  if (!isStaleEpoch(epoch) && options.broadcast !== false) {
    broadcastLocalStateChanged(epoch);
  }
}

async function loadSyncQueueInternal(epoch: number): Promise<SyncQueueItem[]> {
  if (isStaleEpoch(epoch)) return [];
  const outcome = await openDatabase(epoch);
  if (outcome.status === 'stale' || isStaleEpoch(epoch)) return [];

  if (outcome.status === 'fallback') {
    return readFallbackEnvelope(epoch).syncQueue;
  }

  try {
    const tx = outcome.db.transaction('syncQueue', 'readonly');
    const items = await idbGetAll<SyncQueueItem>(tx.objectStore('syncQueue'));
    if (isStaleEpoch(epoch)) return [];
    return items.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
  } catch {
    if (isStaleEpoch(epoch)) return [];
    return readFallbackEnvelope(epoch).syncQueue;
  }
}

async function saveSyncQueueInternal(queue: SyncQueueItem[], epoch: number): Promise<void> {
  if (isStaleEpoch(epoch)) return;
  const outcome = await openDatabase(epoch);
  if (outcome.status === 'stale' || isStaleEpoch(epoch)) return;

  if (outcome.status === 'fallback') {
    const env = readFallbackEnvelope(epoch);
    if (isStaleEpoch(epoch)) return;
    env.syncQueue = queue;
    writeFallbackEnvelope(env, epoch);
    return;
  }

  try {
    const tx = outcome.db.transaction('syncQueue', 'readwrite');
    const store = tx.objectStore('syncQueue');
    store.clear();
    for (const item of queue) {
      store.put(item);
    }
    await awaitTx(tx);
  } catch {
    if (isStaleEpoch(epoch)) return;
    const env = readFallbackEnvelope(epoch);
    if (isStaleEpoch(epoch)) return;
    env.syncQueue = queue;
    writeFallbackEnvelope(env, epoch);
  }
}

// ============================================================================
// Public Serialized & Epoch-Protected Persistence API
// ============================================================================

export function loadFullLocalState(): Promise<LocalHydrationResult | null> {
  const epoch = storageEpoch;
  return runSerialized(
    epoch,
    () => loadFullLocalStateInternal(epoch),
    () => null
  );
}

export function loadInitialScheduleState(
  seedFactory: () => { snapshot: ScheduleDataSnapshot; preferences: UserPreferences },
  options?: LoadInitialStateOptions
): Promise<LocalHydrationResult> {
  const epoch = storageEpoch;
  const isCancelled = () => isStaleEpoch(epoch) || Boolean(options?.signal?.aborted);

  return runSerialized(
    epoch,
    async () => {
      if (isCancelled()) {
        return createEmptyHydrationResult();
      }

      const existing = await loadFullLocalStateInternal(epoch);
      if (isCancelled()) {
        return existing ?? createEmptyHydrationResult();
      }

      const isEmpty =
        !existing ||
        (existing.snapshot.calendars.length === 0 &&
          existing.snapshot.events.length === 0 &&
          existing.snapshot.tasks.length === 0);

      if (!existing || (!existing.seeded && isEmpty)) {
        const seededData = seedFactory();
        if (isCancelled()) {
          return existing ?? createEmptyHydrationResult();
        }
        await saveSnapshotInternal(seededData.snapshot, { broadcast: false }, epoch);
        if (isCancelled()) {
          return existing ?? createEmptyHydrationResult();
        }
        await savePreferencesInternal(seededData.preferences, { broadcast: false }, epoch);
        if (isCancelled()) {
          return existing ?? createEmptyHydrationResult();
        }
        await setMetaFlagInternal('seeded_v1', true, epoch);
        return {
          snapshot: seededData.snapshot,
          preferences: seededData.preferences,
          syncQueue: [],
          lastSyncedAt: null,
          seeded: true,
          backend: activeBackend
        };
      }

      return existing;
    },
    () => createEmptyHydrationResult()
  );
}

export function saveSnapshot(
  snapshot: ScheduleDataSnapshot,
  options: { broadcast?: boolean } = { broadcast: true }
): Promise<void> {
  const epoch = storageEpoch;
  return runSerialized(
    epoch,
    () => saveSnapshotInternal(snapshot, options, epoch),
    () => undefined
  );
}

export function savePreferences(
  preferences: UserPreferences,
  options: { broadcast?: boolean } = { broadcast: true }
): Promise<void> {
  const epoch = storageEpoch;
  return runSerialized(
    epoch,
    () => savePreferencesInternal(preferences, options, epoch),
    () => undefined
  );
}

export function loadSyncQueue(): Promise<SyncQueueItem[]> {
  const epoch = storageEpoch;
  return runSerialized(
    epoch,
    () => loadSyncQueueInternal(epoch),
    () => []
  );
}

export function saveSyncQueue(queue: SyncQueueItem[]): Promise<void> {
  const epoch = storageEpoch;
  return runSerialized(
    epoch,
    () => saveSyncQueueInternal(queue, epoch),
    () => undefined
  );
}

export function enqueueSyncItems(items: SyncQueueItem[]): Promise<SyncQueueItem[]> {
  const epoch = storageEpoch;
  return runSerialized(
    epoch,
    async () => {
      const existing = await loadSyncQueueInternal(epoch);
      if (isStaleEpoch(epoch)) return [];
      const next = [...existing, ...items];
      await saveSyncQueueInternal(next, epoch);
      return next;
    },
    () => []
  );
}

export function removeSyncItems(ids: string[]): Promise<SyncQueueItem[]> {
  const epoch = storageEpoch;
  return runSerialized(
    epoch,
    async () => {
      const removeSet = new Set(ids);
      const existing = await loadSyncQueueInternal(epoch);
      if (isStaleEpoch(epoch)) return [];
      const next = existing.filter((item) => !removeSet.has(item.id));
      await saveSyncQueueInternal(next, epoch);
      return next;
    },
    () => []
  );
}

export function setLastSyncedAt(iso: string | null): Promise<void> {
  const epoch = storageEpoch;
  return runSerialized(
    epoch,
    () => setMetaFlagInternal('last_synced_at', iso, epoch),
    () => undefined
  );
}

export async function getLastSyncedAt(): Promise<string | null> {
  const state = await loadFullLocalState();
  return state?.lastSyncedAt ?? null;
}

export function clearAllLocalData(): Promise<void> {
  const epoch = storageEpoch;
  return runSerialized(
    epoch,
    async () => {
      const outcome = await openDatabase(epoch);
      if (outcome.status === 'stale' || isStaleEpoch(epoch)) return;
      if (outcome.status === 'ready') {
        try {
          const tx = outcome.db.transaction([...ALL_IDB_STORES], 'readwrite');
          for (const name of ALL_IDB_STORES) {
            tx.objectStore(name).clear();
          }
          await awaitTx(tx);
        } catch {
          if (isStaleEpoch(epoch)) return;
          // Fallback clear below
        }
      }
      if (isStaleEpoch(epoch)) return;
      const ls = getSafeLocalStorage();
      if (ls) {
        try {
          ls.removeItem(SCHEDULE_FALLBACK_STORAGE_KEY);
        } catch {
          // Ignore storage SecurityError
        }
      }
      memoryStore.delete(SCHEDULE_FALLBACK_STORAGE_KEY);
    },
    () => undefined
  );
}

export function subscribeLocalBroadcast(onRemoteTabUpdate: () => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  try {
    const channel = new BroadcastChannel(SCHEDULE_LOCAL_BROADCAST_CHANNEL);
    channel.onmessage = (evt: MessageEvent) => {
      if (evt?.data?.type === 'LOCAL_STATE_UPDATED' && evt.data.senderId !== TAB_SENDER_ID) {
        onRemoteTabUpdate();
      }
    };
    return () => {
      try {
        channel.close();
      } catch {
        // Ignore close errors
      }
    };
  } catch {
    return () => {};
  }
}
