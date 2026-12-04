import React, { useCallback, useEffect, useRef, useState } from 'react';
import { LucideIcon, SquircleIconBadge } from './BrandMark';
import { ClockHandsLoader, CopyMorphButton } from './UiMomentsPrimitives';
import { COLOR_TOKEN_LIST, COLOR_TOKEN_PALETTE } from '../data/seedData';
import { isValidUuid } from '../services/memberAuthService';
import { useScheduleStore } from '../store/useScheduleStore';
import { useBackdropDismissGuard } from '../utils/uiMomentsMotion';
import type { CalendarRole, ColorToken } from '../types/schedule';

function formatInviteExpiry(iso?: string | null): { text: string; expired: boolean } | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const expired = ms <= Date.now();
  const d = new Date(ms);
  const formatted = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(
    d.getDate()
  ).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(
    2,
    '0'
  )}`;
  return {
    text: expired ? `邀請碼已於 ${formatted} 過期` : `有效至 ${formatted}`,
    expired
  };
}

export default function SharedCalendarModal() {
  const {
    activeModal,
    closeModal,
    openModal,
    currentMember,
    calendars,
    createSharedCalendar,
    joinSharedCalendar,
    rotateCalendarInviteCode,
    refreshSharedCalendars,
    leaveSharedCalendar,
    deleteSharedCalendar,
    updateCalendarMemberRole,
    removeCalendarMember,
    getCurrentUserRoleForCalendar,
    showToast
  } = useScheduleStore();

  const [newCalName, setNewCalName] = useState('');
  const [newCalDesc, setNewCalDesc] = useState('');
  const [newCalColor, setNewCalColor] = useState<ColorToken>('violet');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [inviteInput, setInviteInput] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  const [refreshing, setRefreshing] = useState(false);
  const [rotatingCalId, setRotatingCalId] = useState<string | null>(null);
  const [copiedCalId, setCopiedCalId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    calId: string;
    kind: 'leave' | 'delete';
  } | null>(null);
  const [processingCalId, setProcessingCalId] = useState<string | null>(null);

  const copyTimerRef = useRef<number | null>(null);
  const backdropGuard = useBackdropDismissGuard(closeModal);

  const isCloudLoggedIn = Boolean(currentMember && isValidUuid(currentMember.uid));

  const handleManualRefresh = useCallback(async () => {
    if (!isCloudLoggedIn) return;
    setRefreshing(true);
    try {
      await refreshSharedCalendars();
    } finally {
      setRefreshing(false);
    }
  }, [isCloudLoggedIn, refreshSharedCalendars]);

  useEffect(() => {
    if (activeModal === 'shared' && isCloudLoggedIn) {
      void handleManualRefresh();
    }
    if (activeModal !== 'shared') {
      setConfirmAction(null);
      setCreateError(null);
      setJoinError(null);
    }
  }, [activeModal, isCloudLoggedIn, handleManualRefresh]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  if (activeModal !== 'shared') return null;

  const sharedCalendars = calendars.filter((c) => c.isShared);

  const handleCreateShared = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCalName.trim() || creating) return;
    setCreateError(null);
    setCreating(true);
    try {
      const res = await createSharedCalendar({
        name: newCalName.trim(),
        description: newCalDesc.trim() || '多人協作共享日曆',
        colorToken: newCalColor
      });
      if (res.success) {
        setNewCalName('');
        setNewCalDesc('');
        setCreateError(null);
        setJoinError(null);
      } else {
        setCreateError(res.error || '建立共享日曆失敗，請稍後再試。');
      }
    } finally {
      setCreating(false);
    }
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = inviteInput.trim().toUpperCase();
    if (!clean || joining) return;
    setJoinError(null);
    setJoining(true);
    try {
      const res = await joinSharedCalendar(clean);
      if (res.success) {
        setInviteInput('');
        setJoinError(null);
      } else {
        setJoinError(res.error || `邀請碼「${clean}」不存在或已過期，請確認邀請碼是否正確。`);
      }
    } finally {
      setJoining(false);
    }
  };

  const handleRotateCode = async (calId: string) => {
    setRotatingCalId(calId);
    try {
      await rotateCalendarInviteCode(calId, 7);
    } finally {
      setRotatingCalId(null);
    }
  };

  const handleConfirmGroupAction = async (calId: string, kind: 'leave' | 'delete') => {
    setProcessingCalId(calId);
    try {
      const res =
        kind === 'delete' ? await deleteSharedCalendar(calId) : await leaveSharedCalendar(calId);
      if (res.success) {
        setConfirmAction(null);
      }
    } finally {
      setProcessingCalId(null);
    }
  };

  const handleCopyCode = async (calId: string, code: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      }
    } catch {
      // Ignore clipboard fallback
    }
    setCopiedCalId(calId);
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedCalId(null), 1800);
    showToast(`已複製共享邀請碼：${code}`, { icon: 'copy' });
  };

  return (
    <div
      data-testid="shared-calendar-modal"
      className="um-backdrop-enter fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/50 backdrop-blur-md"
      {...backdropGuard}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="多人共享日曆與成員權限管理"
        onClick={(e) => e.stopPropagation()}
        className="um-modal-enter landscape-compact-modal max-h-dvh-92 overflow-y-auto w-full max-w-2xl bento-glass-card p-5 sm:p-6 space-y-5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <LucideIcon name="users" size={20} className="theme-accent-text shrink-0" />
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-main)]">
                多人共享日曆與協作
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                與家人、情侶或團隊共用行事曆，在每一筆行程內即時留言討論
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {isCloudLoggedIn && (
              <button
                type="button"
                data-testid="shared-refresh-btn"
                disabled={refreshing}
                onClick={() => void handleManualRefresh()}
                aria-label="重新整理共享日曆與成員清單"
                title="立即與雲端同步最新共享群組與成員"
                className="p-2 rounded-xl hover:bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] transition-colors disabled:opacity-50"
              >
                <LucideIcon
                  name="refresh-cw"
                  size={16}
                  className={refreshing ? 'animate-spin' : ''}
                />
              </button>
            )}
            <button
              type="button"
              onClick={closeModal}
              aria-label="關閉共享日曆管理"
              className="p-2 rounded-xl hover:bg-[var(--surface-subtle)] text-[var(--text-muted)] transition-colors"
            >
              <LucideIcon name="x" size={18} />
            </button>
          </div>
        </div>

        {!isCloudLoggedIn ? (
          /* Cloud Membership Gate — prevents unverified local-only fake invite codes */
          <section
            data-testid="shared-auth-gate"
            className="p-6 sm:p-8 rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--surface-subtle)]/75 text-center space-y-4"
          >
            <div className="flex justify-center">
              <SquircleIconBadge name="shield-check" size="md" />
            </div>
            <div className="space-y-1.5 max-w-md mx-auto">
              <h3 className="text-sm sm:text-base font-extrabold text-[var(--text-main)]">
                登入雲端會員以啟用多人共享群組
              </h3>
              <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                共享日曆邀請碼與即時成員同步須透過咩創意雲端帳號進行權限驗證。登入或註冊會員後，即可建立專屬共享群組或輸入夥伴的邀請碼加入協作。
              </p>
            </div>
            <div className="flex items-center justify-center gap-2 flex-wrap pt-1">
              <button
                type="button"
                data-testid="shared-open-member-portal-btn"
                onClick={() => openModal('member')}
                className="btn-sky-primary px-5 py-2.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5"
              >
                <LucideIcon name="user-check" size={14} />
                <span>前往登入／註冊雲端會員</span>
              </button>
            </div>
          </section>
        ) : (
          <>
            {/* Join via 6-12 Char Invite Code */}
            <form
              onSubmit={handleJoin}
              className="p-4 rounded-2xl bg-[var(--surface-subtle)] border border-[var(--border-subtle)] space-y-2.5"
            >
              <label className="block text-xs font-extrabold text-[var(--text-main)]">
                透過邀請碼加入共享日曆（支援 6–8 碼）
              </label>
              <div className="flex flex-col min-[420px]:flex-row items-stretch min-[420px]:items-center gap-2">
                <input
                  type="text"
                  data-testid="shared-join-code-input"
                  value={inviteInput}
                  onChange={(e) => {
                    setInviteInput(e.target.value.toUpperCase());
                    if (joinError) setJoinError(null);
                  }}
                  maxLength={12}
                  placeholder="輸入 6–8 碼共享邀請碼"
                  className="flex-1 min-w-0 w-full px-3 py-2 rounded-xl text-xs font-mono font-bold uppercase tracking-wider bg-[var(--surface-glass)] border border-[var(--border-subtle)] text-[var(--text-main)]"
                />
                <button
                  type="submit"
                  data-testid="shared-join-submit-btn"
                  disabled={!inviteInput.trim() || joining}
                  className="btn-sky-primary px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-45"
                >
                  {joining ? (
                    <ClockHandsLoader
                      size={14}
                      label="正在加入共享日曆"
                      data-testid="shared-join-clock-loader"
                    />
                  ) : (
                    <LucideIcon name="user-plus" size={14} />
                  )}
                  <span>{joining ? '加入中...' : '加入日曆'}</span>
                </button>
              </div>
              <p className="text-[11px] text-[var(--text-muted)] flex items-center gap-1.5">
                <LucideIcon name="shield-check" size={12} className="theme-accent-text shrink-0" />
                <span>
                  新成員預設以「僅檢視與留言 (Viewer)」加入以保障排程安全，擁有者可隨時升級為編輯者。
                </span>
              </p>
              {joinError && (
                <div
                  role="alert"
                  data-testid="shared-join-error"
                  className="flex items-start gap-2 px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-400/35 text-[11px] font-semibold text-rose-700 dark:text-rose-300 leading-relaxed"
                >
                  <LucideIcon name="circle-alert" size={14} className="mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <div>{joinError}</div>
                    <div className="text-[10px] opacity-85 mt-0.5">
                      如需建立新的共享團隊，請使用下方「建立新的多人共享日曆」區塊。
                    </div>
                  </div>
                </div>
              )}
            </form>

            {/* Active Shared Calendars & Member Roles */}
            <section className="space-y-3">
              <h3 className="text-xs font-extrabold text-[var(--text-muted)] uppercase tracking-wider">
                已參與的共享日曆 ({sharedCalendars.length})
              </h3>

              {sharedCalendars.length === 0 ? (
                <div
                  data-testid="shared-empty-state"
                  className="py-8 px-4 rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--surface-subtle)]/55 text-center space-y-2.5"
                >
                  <div className="flex justify-center">
                    <SquircleIconBadge name="users" size="sm" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm font-bold text-[var(--text-main)]">
                      尚未建立或加入共享群組
                    </p>
                    <p className="text-xs text-[var(--text-muted)] max-w-sm mx-auto leading-relaxed">
                      輸入夥伴分享的 6–8 碼邀請碼即可加入協作，或在下方建立您的第一個多人共享日曆。
                    </p>
                  </div>
                </div>
              ) : (
                sharedCalendars.map((cal) => {
                  const palette = COLOR_TOKEN_PALETTE[cal.colorToken] || COLOR_TOKEN_PALETTE.violet;
                  const myRole = getCurrentUserRoleForCalendar(cal.id);
                  const canManageMembers = myRole === 'owner';
                  const expiry = formatInviteExpiry(cal.inviteExpiresAt);
                  const isConfirming = confirmAction?.calId === cal.id;
                  const isProcessing = processingCalId === cal.id;

                  return (
                    <div
                      key={cal.id}
                      data-testid={`shared-cal-card-${cal.id}`}
                      className="p-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)]/70 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2 flex-wrap">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <span className={`w-3 h-3 mt-1 rounded-full shrink-0 ${palette.dotClass}`} />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <h4 className="text-sm font-extrabold text-[var(--text-main)] schedule-title-wrap">
                                {cal.name}
                              </h4>
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold theme-accent-soft">
                                {myRole === 'owner'
                                  ? '擁有者'
                                  : myRole === 'editor'
                                    ? '可編輯與留言'
                                    : '僅檢視與留言'}
                              </span>
                            </div>
                            <p className="text-[11px] text-[var(--text-muted)]">{cal.description}</p>
                          </div>
                        </div>

                        {cal.inviteCode && (
                          <div className="flex flex-col items-end gap-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <CopyMorphButton
                                copied={copiedCalId === cal.id}
                                idleLabel={`邀請碼：${cal.inviteCode}`}
                                copiedLabel="已複製邀請碼"
                                data-testid={`copy-invite-code-${cal.id}`}
                                onClick={() => void handleCopyCode(cal.id, cal.inviteCode!)}
                                className="btn-sky-secondary px-3 py-1.5 rounded-xl text-xs font-mono font-bold"
                              />
                              {canManageMembers && (
                                <button
                                  type="button"
                                  data-testid={`rotate-invite-code-${cal.id}`}
                                  disabled={rotatingCalId === cal.id}
                                  onClick={() => void handleRotateCode(cal.id)}
                                  title="重新產生 8 碼安全邀請碼（7 天有效，舊碼立即失效）"
                                  aria-label={`輪替「${cal.name}」的共享邀請碼`}
                                  className="btn-sky-secondary px-2.5 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-50"
                                >
                                  <LucideIcon
                                    name="refresh-cw"
                                    size={12}
                                    className={rotatingCalId === cal.id ? 'animate-spin' : ''}
                                  />
                                  <span>輪替</span>
                                </button>
                              )}
                            </div>
                            {expiry && (
                              <span
                                data-testid={`invite-expiry-${cal.id}`}
                                className={`text-[10px] font-mono inline-flex items-center gap-1 ${
                                  expiry.expired
                                    ? 'text-rose-600 dark:text-rose-400 font-bold'
                                    : 'text-[var(--text-muted)]'
                                }`}
                              >
                                <LucideIcon
                                  name={expiry.expired ? 'triangle-alert' : 'clock'}
                                  size={10}
                                />
                                <span>
                                  {expiry.text}
                                  {expiry.expired && canManageMembers ? '（請點擊輪替重新產生）' : ''}
                                </span>
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Members, Role Selector & Remove Member Action */}
                      <div className="space-y-1.5 pt-2 border-t border-[var(--border-subtle)]">
                        <div
                          data-testid={`shared-member-count-${cal.id}`}
                          className="text-[11px] font-bold text-[var(--text-muted)]"
                        >
                          成員權限 ({cal.members?.length || 1} 人)
                        </div>
                        {(cal.members || []).map((member) => {
                          const isOwnerMember = member.role === 'owner' || member.userId === cal.ownerId;
                          return (
                            <div
                              key={`${cal.id}-${member.userId}`}
                              data-testid={`shared-member-row-${cal.id}-${member.userId}`}
                              className="flex items-center justify-between gap-2 text-xs py-1 flex-wrap sm:flex-nowrap"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <LucideIcon name="user" size={13} className="theme-accent-text shrink-0" />
                                <span className="font-semibold text-[var(--text-main)] schedule-title-wrap">
                                  {member.displayName}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <select
                                  aria-label={`${member.displayName} 的共享權限`}
                                  data-testid={`member-role-select-${cal.id}-${member.userId}`}
                                  value={member.role}
                                  disabled={isOwnerMember || !canManageMembers}
                                  onChange={(e) =>
                                    updateCalendarMemberRole(
                                      cal.id,
                                      member.userId,
                                      e.target.value as CalendarRole
                                    )
                                  }
                                  className="px-2 py-1 rounded-lg text-[11px] font-bold bg-[var(--surface-glass)] border border-[var(--border-subtle)] disabled:opacity-70"
                                >
                                  <option value="owner">擁有者 (Owner)</option>
                                  <option value="editor">可編輯與留言 (Editor)</option>
                                  <option value="viewer">僅檢視與留言 (Viewer)</option>
                                </select>
                                {!isOwnerMember && canManageMembers && (
                                  <button
                                    type="button"
                                    data-testid={`remove-member-${cal.id}-${member.userId}`}
                                    onClick={() => removeCalendarMember(cal.id, member.userId)}
                                    aria-label={`移除成員 ${member.displayName}`}
                                    title={`移除成員 ${member.displayName}`}
                                    className="px-2 py-1 rounded-lg text-[11px] font-bold text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-400/25 hover:bg-rose-500/20 inline-flex items-center gap-1 transition-colors"
                                  >
                                    <LucideIcon name="user-minus" size={12} />
                                    <span>移除</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {/* Group Management Footer: Owner Delete OR Member Leave with Inline Two-Step Confirm */}
                      <div className="pt-2 border-t border-[var(--border-subtle)] flex items-center justify-end gap-2 flex-wrap">
                        {isConfirming ? (
                          <div
                            data-testid={`shared-confirm-bar-${cal.id}`}
                            className="w-full flex items-center justify-between gap-2 flex-wrap px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-400/35 text-[11px]"
                          >
                            <span className="font-semibold text-rose-700 dark:text-rose-300">
                              {confirmAction.kind === 'delete'
                                ? `確定永久刪除「${cal.name}」與其共享行程、留言？`
                                : `確定退出共享群組「${cal.name}」？`}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                disabled={isProcessing}
                                onClick={() => setConfirmAction(null)}
                                className="px-2.5 py-1 rounded-lg font-bold bg-[var(--surface-glass)] border border-[var(--border-subtle)] text-[var(--text-main)]"
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                data-testid={`confirm-${confirmAction.kind}-shared-cal-${cal.id}`}
                                disabled={isProcessing}
                                onClick={() => void handleConfirmGroupAction(cal.id, confirmAction.kind)}
                                className="px-2.5 py-1 rounded-lg font-bold bg-rose-600 text-white hover:bg-rose-700 inline-flex items-center gap-1 disabled:opacity-50 transition-colors"
                              >
                                {isProcessing && <ClockHandsLoader size={12} label="處理中" />}
                                <span>{confirmAction.kind === 'delete' ? '確認刪除' : '確認退出'}</span>
                              </button>
                            </div>
                          </div>
                        ) : canManageMembers ? (
                          <button
                            type="button"
                            data-testid={`delete-shared-cal-${cal.id}`}
                            onClick={() => setConfirmAction({ calId: cal.id, kind: 'delete' })}
                            className="px-2.5 py-1 rounded-lg text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-500/15 inline-flex items-center gap-1 transition-colors"
                          >
                            <LucideIcon name="trash-2" size={12} />
                            <span>刪除群組</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            data-testid={`leave-shared-cal-${cal.id}`}
                            onClick={() => setConfirmAction({ calId: cal.id, kind: 'leave' })}
                            className="px-2.5 py-1 rounded-lg text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-500/15 inline-flex items-center gap-1 transition-colors"
                          >
                            <LucideIcon name="log-out" size={12} />
                            <span>退出群組</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </section>

            {/* Create New Shared Calendar */}
            <form
              onSubmit={handleCreateShared}
              className="p-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)]/70 space-y-3"
            >
              <h3 className="text-xs font-extrabold text-[var(--text-main)] inline-flex items-center gap-1.5">
                <LucideIcon name="plus" size={14} className="theme-accent-text" />
                <span>建立新的多人共享日曆</span>
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  type="text"
                  data-testid="shared-create-name-input"
                  value={newCalName}
                  disabled={creating}
                  onChange={(e) => {
                    setNewCalName(e.target.value);
                    if (createError) setCreateError(null);
                  }}
                  placeholder="共享日曆名稱（例如：家庭行程、旅行規劃）"
                  className="px-3 py-2 rounded-xl text-xs bg-[var(--surface-glass)] border border-[var(--border-subtle)] text-[var(--text-main)]"
                />
                <input
                  type="text"
                  value={newCalDesc}
                  disabled={creating}
                  onChange={(e) => setNewCalDesc(e.target.value)}
                  placeholder="簡短說明（選填）"
                  className="px-3 py-2 rounded-xl text-xs bg-[var(--surface-glass)] border border-[var(--border-subtle)] text-[var(--text-main)]"
                />
              </div>
              {createError && (
                <div
                  role="alert"
                  data-testid="shared-create-error"
                  className="flex items-start gap-2 px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-400/35 text-[11px] font-semibold text-rose-700 dark:text-rose-300 leading-relaxed"
                >
                  <LucideIcon name="circle-alert" size={14} className="mt-0.5 shrink-0" />
                  <span>{createError}</span>
                </div>
              )}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5">
                  {COLOR_TOKEN_LIST.slice(0, 6).map((c) => (
                    <button
                      key={c.token}
                      type="button"
                      aria-label={`選擇顏色 ${c.label}`}
                      onClick={() => setNewCalColor(c.token)}
                      className={`w-6 h-6 rounded-full ${c.dotClass} ${
                        newCalColor === c.token
                          ? 'ring-2 ring-offset-2 ring-[var(--accent-primary)]'
                          : 'opacity-70'
                      }`}
                    />
                  ))}
                </div>
                <button
                  type="submit"
                  data-testid="shared-create-submit-btn"
                  disabled={!newCalName.trim() || creating}
                  className="btn-sky-primary px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-45"
                >
                  {creating ? (
                    <ClockHandsLoader
                      size={14}
                      label="正在建立雲端共享日曆"
                      data-testid="shared-create-clock-loader"
                    />
                  ) : (
                    <LucideIcon name="share-2" size={14} />
                  )}
                  <span>{creating ? '雲端建立中...' : '建立並產生邀請碼'}</span>
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
