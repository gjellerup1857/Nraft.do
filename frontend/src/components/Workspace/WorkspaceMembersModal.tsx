import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import { ApiService } from '../../services/api';
import { toastMessage } from '../../state/ui';
import { WorkspaceMember, WorkspaceItem } from '../../types';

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

  useEffect(() => {
    loadMembers();
  }, [currentWorkspaceId]);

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
        toastMessage.value = { text: ` 邀請信件已成功寄送至 ${inviteEmail}！` };
      } else {
        toastMessage.value = { text: `邀請已建立！Magic Link 連結已備妥。` };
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

  const handleRemove = async (targetEmail: string) => {
    if (!confirm(`確定要移除成員「${targetEmail}」嗎？`)) return;
    try {
      const updated = await ApiService.removeWorkspaceMember(currentWorkspaceId, targetEmail);
      setMembers(updated);
      if (onMembersUpdated) onMembersUpdated(updated);
      toastMessage.value = { text: `已移除成員 ${targetEmail}` };
    } catch (err: any) {
      toastMessage.value = { text: `移除失敗: ${err.message || '請稍後再試'}` };
    }
  };

  return (
    <div class="nui-modal-overlay" onClick={onClose}>
      <div class="nui-modal-card nui-members-modal" onClick={(e) => e.stopPropagation()}>
        <div class="nui-modal-header">
          <div class="nui-modal-header__title">
            <span class="header-icon"></span>
            <span>空間成員管理與邀請</span>
          </div>
          <button class="nui-modal-close-btn" onClick={onClose} title="關閉">✕</button>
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

          {/* 若剛生成 Magic Link，展示快捷複製卡片 */}
          {lastMagicLink && (
            <div style={{
              background: 'linear-gradient(180deg, rgba(16, 185, 129, 0.08) 0%, rgba(16, 185, 129, 0.03) 100%)',
              border: '1px solid rgba(16, 185, 129, 0.3)',
              borderRadius: '10px',
              padding: '14px 16px',
              marginBottom: '20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '13px', fontWeight: 600, color: '#10b981', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span>️</span>
                  <span>{lastMagicLink.sent ? '已寄出電子郵件邀請' : '專屬 Magic Link 邀請函已就緒'}</span>
                </span>
                <span style={{ fontSize: '11px', color: '#8b949e' }}>
                  受邀者：{lastMagicLink.email}
                </span>
              </div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '4px' }}>
                <input
                  type="text"
                  readOnly
                  value={lastMagicLink.link}
                  style={{
                    flex: 1,
                    background: '#0d1117',
                    border: '1px solid #30363d',
                    borderRadius: '6px',
                    padding: '8px 10px',
                    fontSize: '12px',
                    color: '#94a3b8',
                    fontFamily: 'monospace'
                  }}
                  onClick={(e) => (e.target as HTMLInputElement).select()}
                />
                <button
                  type="button"
                  onClick={handleCopyLink}
                  style={{
                    background: copiedLink ? '#059669' : '#10b981',
                    color: '#ffffff',
                    border: 'none',
                    borderRadius: '6px',
                    padding: '8px 14px',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    transition: 'all 0.15s ease'
                  }}
                >
                  {copiedLink ? '✓ 已複製' : '複製 Magic Link'}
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
                return (
                  <div key={m.email} class="ws-member-item-row">
                    <div class="member-left">
                      <div class="member-avatar-circle" style={{ backgroundColor: isOwner ? '#059669' : '#9333ea' }}>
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
                      {!isOwner && (
                        <button
                          type="button"
                          class="member-remove-btn"
                          onClick={() => handleRemove(m.email)}
                          title="從此空間移除"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div class="nui-modal-footer">
          <button class="nui-close-pill-btn" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
