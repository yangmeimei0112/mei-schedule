import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import App from '../App';
import { createCleanInitialScheduleState } from '../data/seedData';
import * as localStore from '../services/localStore';
import { saveCurrentMember, type MemberProfile } from '../services/memberAuthService';
import {
  generateSecureInviteCode,
  joinSharedCalendarRemote,
  rotateSharedInviteCodeRemote,
  rowToCalendarMember
} from '../services/scheduleSyncService';
import { supabase } from '../services/supabaseClient';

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
    const rpcOk = vi.fn().mockResolvedValue({ data: 'K9P4M7Q2', error: null });
    const okClient = { rpc: rpcOk } as unknown as SupabaseClient;

    const okRes = await rotateSharedInviteCodeRemote(validUuid, 90, okClient);
    expect(rpcOk).toHaveBeenCalledWith('mei_schedule_rotate_invite_code', {
      p_calendar_id: validUuid,
      p_valid_days: 30
    });
    expect(okRes.mode).toBe('cloud');
    expect(okRes.inviteCode).toBe('K9P4M7Q2');
    expect(okRes.inviteExpiresAt).toBeTruthy();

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
        upsert: async () => {
          if (table === 'mei_schedule_calendars' && rotationStarted) {
            calendarUpsertsDuringRotate += 1;
          }
          return { data: null, error: null };
        },
        then: (resolve: (val: unknown) => void) => resolve({ data: apply(), error: null })
      };
      return qb as never;
    });

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('open-shared-modal-btn'));
    const modal = await screen.findByTestId('shared-calendar-modal');
    expect(modal).toBeInTheDocument();

    const copyBtn = await screen.findByTestId(`copy-invite-code-${sharedCalId}`);
    expect(copyBtn).toHaveTextContent('INIT2345');
    await waitFor(() => expect(screen.getByTestId('shared-refresh-btn')).not.toBeDisabled());

    rotationStarted = true;
    fireEvent.click(screen.getByTestId(`rotate-invite-code-${sharedCalId}`));
    await waitFor(() => {
      expect(screen.getByTestId(`copy-invite-code-${sharedCalId}`).textContent).toContain('K9P4M7Q2');
      expect(screen.getByTestId('studio-toast')).toHaveTextContent('已更新 8 碼共享邀請碼');
    });
    expect(screen.getByTestId(`copy-invite-code-${sharedCalId}`).textContent).toMatch(
      /[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}/
    );
    expect(calendarUpsertsDuringRotate).toBe(0);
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
