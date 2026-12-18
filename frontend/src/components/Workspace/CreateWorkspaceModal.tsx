import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import { ApiService } from '../../services/api';
import { toastMessage } from '../../state/ui';
import { WorkspaceItem } from '../../types';
import { CloseIcon, HomeIcon, UsersIcon } from '../Common/LineIcons';
import { FolderIcon } from '../Common/FolderIcon';

interface CreateWorkspaceModalProps {
  onClose: () => void;
  onWorkspaceCreated: (workspace: WorkspaceItem, token: string) => void;
}

export function CreateWorkspaceModal({ onClose, onWorkspaceCreated }: CreateWorkspaceModalProps) {
  const [name, setName] = useState('');
  const [type, setType] = useState<'personal' | 'team'>('team');
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSubmitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, isSubmitting]);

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
      const createdId = res?.workspace?.id || res?.workspaceId || '';
      if (!createdId) {
        throw new Error('伺服器未回傳新工作區識別碼');
      }
      const createdWorkspace: WorkspaceItem = {
        ...(res?.workspace || {
          id: createdId,
          name: fullName,
          type,
          role: 'owner',
          memberCount: 1,
        }),
        id: createdId,
        name: res?.workspace?.name || fullName,
        type: res?.workspace?.type || type,
        isDefault: typeof res?.workspace?.isDefault === 'boolean' ? res.workspace.isDefault : false,
      };
      toastMessage.value = { text: `成功建立「${createdWorkspace.name}」工作區！` };
      onWorkspaceCreated(createdWorkspace, res?.token || '');
      onClose();
    } catch (err: any) {
      toastMessage.value = { text: `建立失敗: ${err.message || '請稍後再試'}` };
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      class="nui-modal-overlay nui-modal-overlay--topmost nui-create-ws-overlay"
      onClick={() => !isSubmitting && onClose()}
    >
      <div
        class="nui-modal-card nui-create-ws-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="建立新工作區空間"
      >
        <div class="nui-modal-sheet-handle" aria-hidden="true" />

        <div class="nui-modal-header">
          <div class="nui-modal-header__title">
            <span class="header-icon" aria-hidden="true">
              <FolderIcon size={19} />
            </span>
            <span>建立新工作區空間</span>
          </div>
          <button
            type="button"
            class="nui-modal-close-btn"
            onClick={() => !isSubmitting && onClose()}
            title="關閉"
            aria-label="關閉"
            disabled={isSubmitting}
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} class="nui-create-ws-form">
          {/* 空間類型選擇 (個人空間 vs 團隊工作區) */}
          <div class="ws-form-group">
            <label class="ws-form-label">空間類型：</label>
            <div class="ws-type-selector" role="radiogroup" aria-label="空間類型">
              <button
                type="button"
                role="radio"
                aria-checked={type === 'team'}
                class={`ws-type-card ${type === 'team' ? 'active' : ''}`}
                onClick={() => setType('team')}
              >
                <span class="type-icon" aria-hidden="true">
                  <UsersIcon size={19} />
                </span>
                <div class="type-info">
                  <span class="type-title">團隊工作區 (推薦)</span>
                  <span class="type-desc">可透過 Email 邀請成員協同編輯與管理</span>
                </div>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={type === 'personal'}
                class={`ws-type-card ${type === 'personal' ? 'active' : ''}`}
                onClick={() => setType('personal')}
              >
                <span class="type-icon" aria-hidden="true">
                  <HomeIcon size={19} />
                </span>
                <div class="type-info">
                  <span class="type-title">個人獨立空間</span>
                  <span class="type-desc">僅供您個人記錄與獨立整理</span>
                </div>
              </button>
            </div>
          </div>

          {/* 輸入名稱 */}
          <div class="ws-form-group">
            <label class="ws-form-label" for="create-ws-name-input">空間名稱：</label>
            <input
              id="create-ws-name-input"
              type="text"
              class="ws-name-input"
              placeholder="例如：AI 產品研發小組、行銷專案庫..."
              value={name}
              onInput={(e) => setName((e.target as HTMLInputElement).value)}
              autoFocus
            />
          </div>

          <div class="ws-modal-actions">
            <button type="button" class="nui-cancel-btn" onClick={onClose} disabled={isSubmitting}>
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
