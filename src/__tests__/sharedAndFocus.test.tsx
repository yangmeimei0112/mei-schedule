import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { SEED_CAL_SHARED, SEED_EVT_SHARED_REVIEW } from '../data/seedData';
import { focusAudioEngine } from '../services/focusAudioEngine';
import { clearOnlineMusicCacheForTests } from '../services/onlineMusicService';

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

  it('supports shared calendar creation, removing non-owner members with Undo, protecting owner, and posting live comments', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    // Open Shared Calendar Modal
    fireEvent.click(screen.getByTestId('open-shared-modal-btn'));
    const sharedModal = await screen.findByTestId('shared-calendar-modal', {}, { timeout: 5000 });

    // Title must NOT contain TimeTree brand label
    expect(within(sharedModal).getByText('多人共享日曆與協作')).toBeInTheDocument();
    expect(sharedModal.textContent).not.toMatch(/TimeTree/i);

    // Seeded shared calendar starts with 3 members; owner has NO remove button, non-owner does
    expect(screen.getByTestId(`shared-member-count-${SEED_CAL_SHARED}`)).toHaveTextContent('3 人');
    expect(screen.queryByTestId(`remove-member-${SEED_CAL_SHARED}-local-guest`)).toBeNull();
    const removeLinBtn = screen.getByTestId(`remove-member-${SEED_CAL_SHARED}-demo-editor-lin`);
    expect(removeLinBtn).toBeInTheDocument();

    // Remove member 林小語 -> count drops to 2 and Undo Toast restores her
    fireEvent.click(removeLinBtn);
    await waitFor(() => {
      expect(screen.getByTestId(`shared-member-count-${SEED_CAL_SHARED}`)).toHaveTextContent('2 人');
      expect(screen.queryByTestId(`shared-member-row-${SEED_CAL_SHARED}-demo-editor-lin`)).toBeNull();
      expect(screen.getByTestId('studio-toast')).toHaveTextContent('已移除成員「林小語」');
    });

    fireEvent.click(screen.getByTestId('studio-toast-action-btn'));
    await waitFor(() => {
      expect(screen.getByTestId(`shared-member-count-${SEED_CAL_SHARED}`)).toHaveTextContent('3 人');
      expect(screen.getByTestId(`shared-member-row-${SEED_CAL_SHARED}-demo-editor-lin`)).toBeInTheDocument();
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
    expect(within(sharedModal).queryByText(/共享協作日曆/)).toBeNull();

    // Entering an existing invite code notifies user they are already in it and clears error
    fireEvent.change(screen.getByTestId('shared-join-code-input'), {
      target: { value: 'MEI248' }
    });
    fireEvent.click(screen.getByTestId('shared-join-submit-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('shared-join-error')).toBeNull();
      expect(screen.getByTestId('studio-toast')).toHaveTextContent('您已在共享日曆「咩創協作團隊」中');
    });
    expect(within(sharedModal).getByText('已參與的共享日曆 (1)')).toBeInTheDocument();

    // Creating a new shared calendar ONLY happens via the dedicated "建立新的多人共享日曆" block
    fireEvent.change(screen.getByTestId('shared-create-name-input'), {
      target: { value: '家庭週末旅遊' }
    });
    fireEvent.click(screen.getByTestId('shared-create-submit-btn'));
    await waitFor(() => {
      expect(within(sharedModal).getByText('家庭週末旅遊')).toBeInTheDocument();
      expect(within(sharedModal).getByText('已參與的共享日曆 (2)')).toBeInTheDocument();
    });

    // Close modal and open seeded shared event detail drawer to post a comment
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('shared-calendar-modal')).toBeNull());

    const sharedEventCard = screen.getByTestId(`timeline-event-${SEED_EVT_SHARED_REVIEW}`);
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

    // Complete focus session -> stops audio & adds 25m to Analytics Dashboard (125m -> 150m)
    fireEvent.click(screen.getByTestId('focus-complete-record-btn'));
    await waitFor(() => expect(screen.queryByTestId('focus-timer-modal')).toBeNull());
    expect(screen.queryByTestId('focus-mini-pill')).toBeNull();

    fireEvent.click(screen.getByTestId('open-analytics-modal-btn'));
    await screen.findByTestId('analytics-dashboard-modal', {}, { timeout: 5000 });
    expect(screen.getByTestId('analytics-total-focus')).toHaveTextContent('150m');
  });

  it('previews Smart Auto-Fill proposals and applies them atomically with Undo support', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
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
