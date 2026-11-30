import { h } from 'preact';
import { useState } from 'preact/hooks';
import { ApiService } from '../../services/api';
import { toastMessage } from '../../state/ui';
import { WorkspaceItem } from '../../types';

interface CreateWorkspaceModalProps {
  onClose: () => void;
  onWorkspaceCreated: (workspace: WorkspaceItem, token: string) => void;
}

export function CreateWorkspaceModal({ onClose, onWorkspaceCreated }: CreateWorkspaceModalProps) {
  const [name, setName] = useState('');
  const [type, setType] = useState<'personal' | 'team'>('team');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    const wsName = name.trim();
    if (!wsName) {
      toastMessage.value = { text: '請輸入工作區空間名稱' };
      return;
    }

    try {
      setIsSubmitting(true);
      const fullName = wsName;
      const res = await ApiService.createWorkspace(fullName, type);
      toastMessage.value = { text: `成功建立「${fullName}」工作區！` };
      onWorkspaceCreated(res.workspace, res.token);
      onClose();
    } catch (err: any) {
      toastMessage.value = { text: `建立失敗: ${err.message || '請稍後再試'}` };
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div class="nui-modal-overlay nui-modal-overlay--topmost nui-create-ws-overlay" onClick={onClose}>
      <div class="nui-modal-card nui-create-ws-modal" onClick={(e) => e.stopPropagation()}>
        <div class="nui-modal-header">
          <div class="nui-modal-header__title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span class="header-icon" style={{ display: 'inline-flex', alignItems: 'center' }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
              </svg>
            </span>
            <span>建立新工作區空間</span>
          </div>
          <button class="nui-modal-close-btn" onClick={onClose} title="關閉">✕</button>
        </div>

        <form onSubmit={handleSubmit} class="nui-create-ws-form">
          {/* 空間類型選擇 (個人空間 vs 團隊工作區) */}
          <div class="ws-form-group">
            <label class="ws-form-label">空間類型：</label>
            <div class="ws-type-selector">
              <div
                class={`ws-type-card ${type === 'team' ? 'active' : ''}`}
                onClick={() => setType('team')}
              >
                <span class="type-icon" style={{ display: 'inline-flex', alignItems: 'center' }}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                    <circle cx="9" cy="7" r="4" />
                    <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                  </svg>
                </span>
                <div class="type-info">
                  <span class="type-title">團隊工作區 (推薦)</span>
                  <span class="type-desc">可透過 Email 邀請成員協同編輯與管理</span>
                </div>
              </div>

              <div
                class={`ws-type-card ${type === 'personal' ? 'active' : ''}`}
                onClick={() => setType('personal')}
              >
                <span class="type-icon" style={{ display: 'inline-flex', alignItems: 'center' }}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                    <polyline points="9 22 9 12 15 12 15 22" />
                  </svg>
                </span>
                <div class="type-info">
                  <span class="type-title">個人獨立空間</span>
                  <span class="type-desc">僅供您個人記錄與獨立整理</span>
                </div>
              </div>
            </div>
          </div>

          {/* 輸入名稱 */}
          <div class="ws-form-group">
            <label class="ws-form-label">空間名稱：</label>
            <input
              type="text"
              class="ws-name-input"
              placeholder="例如：AI 產品研發小組、行銷專案庫..."
              value={name}
              onInput={(e) => setName((e.target as HTMLInputElement).value)}
              autoFocus
            />
          </div>

          <div class="ws-modal-actions">
            <button type="button" class="nui-cancel-btn" onClick={onClose}>
              取消
            </button>
            <button type="submit" class="nui-submit-btn" disabled={isSubmitting || !name.trim()}>
              {isSubmitting ? '建立中...' : '立即建立並切換'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
