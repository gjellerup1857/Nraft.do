import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import { ApiService } from '../../services/api';
import { toastMessage } from '../../state/ui';
import { WorkspaceMember, WorkspaceItem } from '../../types';
import {
  CheckCircleIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  TrashIcon,
  UsersIcon,
} from '../Common/LineIcons';

interface WorkspaceMembersModalProps {
  workspace: WorkspaceItem | null;
  currentWorkspaceId: string;
  onClose: () => void;
  onMembersUpdated?: (members: WorkspaceMember[]) => void;
}

export function WorkspaceMembersModal({
  workspace,
  currentWorkspaceId,
  onClose,
  onMembersUpdated,
}: WorkspaceMembersModalProps) {
  const [members, setMembers] = useState<WorkspaceMember[]>(workspace?.members || []);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'editor' | 'viewer'>('editor');
  const [isLoading, setIsLoading] = useState(false);
  const [isInviting, setIsInviting] = useState(false);
  const [lastMagicLink, setLastMagicLink] = useState<{ link: string; email: string; sent: boolean } | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [confirmRemoveEmail, setConfirmRemoveEmail] = useState<string | null>(null);
  const [removingEmail, setRemovingEmail] = useState<string | null>(null);

  useEffect(() => {
    loadMembers();
  }, [currentWorkspaceId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (confirmRemoveEmail) {
          setConfirmRemoveEmail(null);
        } else if (!isInviting && !removingEmail) {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, confirmRemoveEmail, isInviting, removingEmail]);

  const loadMembers = async () => {
    try {
      setIsLoading(true);
      const list = await ApiService.getWorkspaceMembers(currentWorkspaceId);
      setMembers(list);
    } catch (err) {
      console.error('載入成員失敗:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleInvite = async (e: Event) => {
    e.preventDefault();
    const inviteEmail = email.trim();
    if (!inviteEmail || !inviteEmail.includes('@')) {
      toastMessage.value = { text: '請輸入有效的電子郵件地址' };
      return;
    }

    try {
      setIsInviting(true);
      const res = await ApiService.inviteWorkspaceMember(
        currentWorkspaceId,
        inviteEmail,
        inviteEmail.split('@')[0],
        role
      );
      setMembers(res.members);
      setEmail('');
      if (onMembersUpdated) onMembersUpdated(res.members);

      if (res.magicLink) {
        setLastMagicLink({
          link: res.magicLink,
          email: inviteEmail,
          sent: !!res.emailSent,
        });
      }

      if (res.emailSent) {
        toastMessage.value = { text: `邀請信件已成功寄送至 ${inviteEmail}！` };
      } else {
        toastMessage.value = { text: '邀請已建立！Magic Link 連結已備妥。' };
      }
    } catch (err: any) {
      toastMessage.value = { text: `邀請失敗: ${err.message || '請稍後再試'}` };
    } finally {
      setIsInviting(false);
    }
  };

  const handleCopyLink = () => {
    if (!lastMagicLink?.link) return;
    navigator.clipboard.writeText(lastMagicLink.link);
    setCopiedLink(true);
    toastMessage.value = { text: '已複製 Magic Link！受邀者點擊即可一鍵加入空間。' };
    setTimeout(() => setCopiedLink(false), 3000);
  };

  const handleConfirmRemove = async (targetEmail: string) => {
    if (removingEmail) return;
    setRemovingEmail(targetEmail);
    try {
      const updated = await ApiService.removeWorkspaceMember(currentWorkspaceId, targetEmail);
      setMembers(updated);
      setConfirmRemoveEmail(null);
      if (onMembersUpdated) onMembersUpdated(updated);
      toastMessage.value = { text: `已移除成員 ${targetEmail}` };
    } catch (err: any) {
      toastMessage.value = { text: `移除失敗: ${err.message || '請稍後再試'}` };
    } finally {
      setRemovingEmail(null);
    }
  };

  return (
    <div class="nui-modal-overlay" onClick={onClose}>
      <div
        class="nui-modal-card nui-members-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="空間成員管理與邀請"
      >
        <div class="nui-modal-sheet-handle" aria-hidden="true" />

        <div class="nui-modal-header">
          <div class="nui-modal-header__title">
            <span class="header-icon" aria-hidden="true">
              <UsersIcon size={18} />
            </span>
            <span>空間成員管理與邀請</span>
          </div>
          <button
            type="button"
            class="nui-modal-close-btn"
            onClick={onClose}
            title="關閉"
            aria-label="關閉"
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <div class="ws-members-content">
          <div class="ws-space-badge-row">
            <span class="space-label">當前空間：</span>
            <span class="space-name">{workspace?.name || '團隊工作區'}</span>
            <span class="space-type-tag">團隊空間</span>
          </div>

          {/* 寄 Email 邀請新成員 */}
          <form onSubmit={handleInvite} class="ws-invite-card">
            <div class="invite-title">透過電子郵件邀請新成員加入：</div>
            <div class="invite-inputs-row">
              <input
                type="email"
                placeholder="輸入對方的 Google / Email 信箱 (如 colleague@gmail.com)"
                value={email}
                onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
                class="invite-email-input"
              />
              <select
                value={role}
                onChange={(e) => setRole((e.target as HTMLSelectElement).value as 'editor' | 'viewer')}
                class="invite-role-select"
              >
                <option value="editor">可編輯修改 (Editor)</option>
                <option value="viewer">僅供檢視 (Viewer)</option>
              </select>
              <button type="submit" class="invite-submit-btn" disabled={isInviting || !email.trim()}>
                {isInviting ? '發送中...' : '寄出邀請'}
              </button>
            </div>
            <div class="invite-desc-note">
              系統將寄送包含專屬 <strong>Magic Link</strong> 的邀請信至對方信箱，受邀者點擊按鈕即可一鍵進入空間！
            </div>
          </form>

          {/* 若剛生成 Magic Link，展示雙主題快捷複製卡片 */}
          {lastMagicLink && (
            <div class="ws-magic-link-card" data-testid="ws-magic-link-card">
              <div class="ws-magic-link-card__header">
                <span class="ws-magic-link-card__status">
                  <CheckCircleIcon size={15} />
                  <span>{lastMagicLink.sent ? '已寄出電子郵件邀請' : '專屬 Magic Link 邀請函已就緒'}</span>
                </span>
                <span class="ws-magic-link-card__recipient">
                  受邀者：{lastMagicLink.email}
                </span>
              </div>
              <div class="ws-magic-link-card__row">
                <input
                  type="text"
                  readOnly
                  value={lastMagicLink.link}
                  class="ws-magic-link-card__input"
                  onClick={(e) => (e.target as HTMLInputElement).select()}
                />
                <button
                  type="button"
                  onClick={handleCopyLink}
                  class={`ws-magic-link-card__copy-btn ${copiedLink ? 'is-copied' : ''}`}
                >
                  {copiedLink ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                  <span>{copiedLink ? '已複製' : '複製 Magic Link'}</span>
                </button>
              </div>
            </div>
          )}

          {/* 現有成員名單 */}
          <div class="ws-members-list-section">
            <div class="members-header-row">
              <span>現有成員名單 ({members.length})</span>
              {isLoading && <span class="loading-hint">載入中...</span>}
            </div>

            <div class="members-scroll-area">
              {members.map((m) => {
                const isOwner = m.role === 'owner';
                const initial = (m.name || m.email)[0].toUpperCase();
                const isConfirming = confirmRemoveEmail === m.email;
                const isRemoving = removingEmail === m.email;
                return (
                  <div key={m.email} class="ws-member-item-row">
                    <div class="member-left">
                      <div
                        class={`member-avatar-circle ${
                          isOwner ? 'member-avatar-circle--owner' : 'member-avatar-circle--member'
                        }`}
                      >
                        {initial}
                      </div>
                      <div class="member-details">
                        <div class="member-name-row">
                          <span class="name">{m.name || m.email.split('@')[0]}</span>
                          {isOwner && <span class="owner-pill">空間擁有者</span>}
                        </div>
                        <span class="email">{m.email}</span>
                      </div>
                    </div>

                    <div class="member-right">
                      <span class={`role-pill ${m.role}`}>
                        {m.role === 'owner' ? '擁有者' : m.role === 'editor' ? '可編輯' : '僅檢視'}
                      </span>
                      {!isOwner && !isConfirming && (
                        <button
                          type="button"
                          class="member-remove-btn"
                          onClick={() => setConfirmRemoveEmail(m.email)}
                          title="從此空間移除"
                          aria-label={`移除成員 ${m.email}`}
                        >
                          <TrashIcon size={13} />
                          <span>移除</span>
                        </button>
                      )}
                      {!isOwner && isConfirming && (
                        <div class="member-remove-confirm" role="group" aria-label={`確認移除成員 ${m.email}`}>
                          <button
                            type="button"
                            class="member-remove-confirm__yes"
                            disabled={isRemoving}
                            onClick={() => void handleConfirmRemove(m.email)}
                          >
                            {isRemoving ? '移除中...' : '確認移除'}
                          </button>
                          <button
                            type="button"
                            class="member-remove-confirm__no"
                            disabled={isRemoving}
                            onClick={() => setConfirmRemoveEmail(null)}
                          >
                            取消
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div class="nui-modal-footer">
          <button type="button" class="nui-close-pill-btn" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
