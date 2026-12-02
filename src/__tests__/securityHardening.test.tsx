import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import App from '../App';
import { SEED_CAL_SHARED } from '../data/seedData';
import {
  generateSecureInviteCode,
  joinSharedCalendarRemote,
  rotateSharedInviteCodeRemote,
  rowToCalendarMember
} from '../services/scheduleSyncService';

const ROOT_DIR = path.resolve(__dirname, '../..');

describe('Security Blueprint Implementation: CSPRNG Invites, Rate Limit P0429, Viewer Least Privilege & Hardening Guards', () => {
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

  it('allows shared calendar owner to rotate invite code to an 8-char CSPRNG code inside SharedCalendarModal', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('open-shared-modal-btn'));
    const modal = await screen.findByTestId('shared-calendar-modal');
    expect(modal).toBeInTheDocument();

    const copyBtn = screen.getByTestId(`copy-invite-code-${SEED_CAL_SHARED}`);
    expect(copyBtn).toHaveTextContent('MEI248');

    fireEvent.click(screen.getByTestId(`rotate-invite-code-${SEED_CAL_SHARED}`));
    await waitFor(() => {
      expect(screen.getByTestId(`copy-invite-code-${SEED_CAL_SHARED}`).textContent).not.toContain('MEI248');
      expect(screen.getByTestId('studio-toast')).toHaveTextContent('已更新 8 碼共享邀請碼');
    });
    expect(screen.getByTestId(`copy-invite-code-${SEED_CAL_SHARED}`).textContent).toMatch(
      /[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}/
    );
  });

  it('verifies Appendix A SQL hardening, strict CSP without unsafe-inline, and Electron webContents hardening', () => {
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
